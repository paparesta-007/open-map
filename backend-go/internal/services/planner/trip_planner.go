package planner

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"math"
	"net/http"
	"sort"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/store"
)

const (
	defaultOSRMDriveURL = "https://router.project-osrm.org/route/v1/driving"
	defaultOSRMBikeURL  = "https://routing.openstreetmap.de/routed-bike/route/v1/driving"
	defaultOSRMFootURL  = "https://routing.openstreetmap.de/routed-foot/route/v1/driving"

	osrmRequestTimeout  = 2600 * time.Millisecond
	// transitColdBudget caps how long /api/plan waits for the public-transit leg (cold GTFS load).
	transitColdBudget = 2800 * time.Millisecond
	// transitBackgroundMax lets a detached cold GTFS load finish and warm caches after responding.
	transitBackgroundMax = 60 * time.Second
	planCacheTTL        = 25 * time.Second
	planCacheMaxEntries = 30
)

// TripSortTabs defines the localized sort tabs returned in TripPlanResponse.
var TripSortTabs = []models.SortTabOption{
	{ID: "recommended", Label: "Consigliato"},
	{ID: "fastest", Label: "Più veloce"},
	{ID: "safest", Label: "Assicurato"},
	{ID: "fewest_transfers", Label: "Meno cambi"},
	{ID: "cheapest", Label: "Economico"},
	{ID: "departure", Label: "Partenza"},
}

var scheduledSummaryModes = map[string]struct{}{
	"transit":    {},
	"train":      {},
	"multimodal": {},
	"flight":     {},
}

var validSortModes = map[string]struct{}{
	"recommended":      {},
	"fastest":          {},
	"safest":           {},
	"departure":        {},
	"fewest_transfers": {},
	"cheapest":         {},
	"greenest":         {},
}

var validModeFilters = map[string]struct{}{
	"all":     {},
	"transit": {},
	"train":   {},
	"car":     {},
	"bike":    {},
	"walk":    {},
}

// TransitQueryOptions configures public transit itinerary lookups.
type TransitQueryOptions struct {
	RailOnly   bool
	MaxOptions int
	ArriveByMs *int64
}

// StopArrivalsOptions configures stop arrival board lookups.
type StopArrivalsOptions struct {
	FeedID          string
	Lat             *float64
	Lon             *float64
	Name            string
	IncludeSiblings *bool
}

// TransitDataProvider decouples the trip planner from concrete transit routing internals.
type TransitDataProvider interface {
	QueryTransitItineraries(ctx context.Context, from, to models.TripPlannerPoint, departureMs int64, opts TransitQueryOptions) ([]models.TripOption, error)
	FindStopsNear(ctx context.Context, lat, lon, maxRadiusMeters float64, limit int, includeNationalRail bool) ([]models.NearbyStopPin, error)
	GetStopArrivals(ctx context.Context, stopID string, opts StopArrivalsOptions) (*models.StopArrivalsResponse, error)
}

// AirportProvider serves airport pins inside a bounding box.
type AirportProvider interface {
	GetAirportsInBounds(bbox models.BoundingBox) []models.AirportPin
}

// FuelProvider serves fuel station prices and spatial queries.
type FuelProvider interface {
	FindNearestStation(lat, lon, maxDistMeters float64) (models.FuelStationRecord, bool)
	GetStationsInBounds(bbox models.BoundingBox, opts poi.FuelQueryOptions) models.FuelStationsResponse
}

// MicromobilityProvider serves GBFS sharing vehicles and stations.
type MicromobilityProvider interface {
	GetItemsInBounds(ctx context.Context, bbox models.BoundingBox, maxItems int) models.MicromobilityResponse
}

// ParkingProvider serves real-time public parking availability.
type ParkingProvider interface {
	GetParkingsInBounds(bbox models.BoundingBox, maxResults int) models.ParkingsResponse
}

// OSRMBaseURLs allows overriding OSRM endpoints (primarily for deterministic tests).
type OSRMBaseURLs struct {
	Driving string
	Cycling string
	Foot    string
}

// Dependencies wires all required and optional backends into TripPlannerService.
type Dependencies struct {
	Store           *store.SpatialStore
	Transit         TransitDataProvider
	Airports        AirportProvider
	Fuel            FuelProvider
	Micromobility   MicromobilityProvider
	Parkings        ParkingProvider
	AllowRemoteOSRM *bool
	OSRMURLs        *OSRMBaseURLs
	HTTPClient      *http.Client
}

// PlanTripOptions configures sort, mode filtering, and departure/arrival target times.
type PlanTripOptions struct {
	DepartureMs *int64
	ArriveByMs  *int64
	Sort        string
	Mode        string
}

type osrmRouteResult struct {
	DistanceMeters float64
	DurationSec    float64
	Shape          []models.CoordPair
	Steps          []models.RouteStepInstruction
}

type planCacheEntry struct {
	expiresAt              time.Time
	rawOptions             []models.TripOption
	recommendedOptionID    string
	warnings               []string
	straightDistanceMeters float64
}

// TripPlannerService computes multi-modal A->B itineraries and nearby multimodal hubs.
type TripPlannerService struct {
	store           *store.SpatialStore
	transit         TransitDataProvider
	airports        AirportProvider
	fuel            FuelProvider
	micromobility   MicromobilityProvider
	parkings        ParkingProvider
	allowRemoteOSRM bool
	osrmURLs        OSRMBaseURLs
	httpClient      *http.Client

	cacheMu    sync.Mutex
	planCache  map[string]planCacheEntry
	cacheOrder []string
}

// NewTripPlannerService constructs a TripPlannerService from the provided dependencies.
func NewTripPlannerService(deps Dependencies) *TripPlannerService {
	allowOSRM := true
	if deps.AllowRemoteOSRM != nil {
		allowOSRM = *deps.AllowRemoteOSRM
	}
	urls := OSRMBaseURLs{
		Driving: defaultOSRMDriveURL,
		Cycling: defaultOSRMBikeURL,
		Foot:    defaultOSRMFootURL,
	}
	if deps.OSRMURLs != nil {
		if deps.OSRMURLs.Driving != "" {
			urls.Driving = strings.TrimRight(deps.OSRMURLs.Driving, "/")
		}
		if deps.OSRMURLs.Cycling != "" {
			urls.Cycling = strings.TrimRight(deps.OSRMURLs.Cycling, "/")
		}
		if deps.OSRMURLs.Foot != "" {
			urls.Foot = strings.TrimRight(deps.OSRMURLs.Foot, "/")
		}
	}
	client := deps.HTTPClient
	if client == nil {
		client = &http.Client{Timeout: 4 * time.Second}
	}
	return &TripPlannerService{
		store:           deps.Store,
		transit:         deps.Transit,
		airports:        deps.Airports,
		fuel:            deps.Fuel,
		micromobility:   deps.Micromobility,
		parkings:        deps.Parkings,
		allowRemoteOSRM: allowOSRM,
		osrmURLs:        urls,
		httpClient:      client,
		planCache:       make(map[string]planCacheEntry, planCacheMaxEntries),
	}
}

// EstimateParkingSearchSec estimates extra circling/maneuvering time inside a live public
// car park based on remaining free spots.
func EstimateParkingSearchSec(freeSpots int) int {
	if freeSpots <= 5 {
		return 420 // ~7 min
	}
	if freeSpots <= 10 {
		return 300 // 5 min
	}
	if freeSpots <= 25 {
		return 180 // 3 min
	}
	if freeSpots <= 60 {
		return 120 // 2 min
	}
	if freeSpots <= 120 {
		return 60 // 1 min
	}
	return 45
}

func buildCurvedOrDirectLine(fromLat, fromLon, toLat, toLon float64) []models.CoordPair {
	const steps = 16
	pts := make([]models.CoordPair, 0, steps+1)
	for i := 0; i <= steps; i++ {
		t := float64(i) / float64(steps)
		lat := fromLat + (toLat-fromLat)*t
		lon := fromLon + (toLon-fromLon)*t
		pts = append(pts, models.CoordPair{lat, lon})
	}
	return pts
}

var osrmDirItalian = map[string]string{
	"left":         "a sinistra",
	"right":        "a destra",
	"slight left":  "leggermente a sinistra",
	"slight right": "leggermente a destra",
	"sharp left":   "stretto a sinistra",
	"sharp right":  "stretto a destra",
	"straight":     "dritto",
	"uturn":        "inversione a U",
}

type rawOSRMStep struct {
	Name     string  `json:"name"`
	Distance float64 `json:"distance"`
	Duration float64 `json:"duration"`
	Maneuver struct {
		Type     string `json:"type"`
		Modifier string `json:"modifier"`
	} `json:"maneuver"`
}

func translateOSRMStep(step rawOSRMStep) models.RouteStepInstruction {
	rawType := strings.TrimSpace(step.Maneuver.Type)
	if rawType == "" {
		rawType = "continue"
	}
	mod := strings.TrimSpace(step.Maneuver.Modifier)
	street := strings.TrimSpace(step.Name)
	dist := math.Round(step.Distance)
	dur := math.Round(step.Duration)

	dirLabel := osrmDirItalian[mod]
	action := "Prosegui"
	switch rawType {
	case "depart":
		action = "Parti"
	case "arrive":
		action = "Arrivo a destinazione"
	case "turn":
		action = strings.TrimSpace("Svolta " + dirLabel)
	case "roundabout", "rotary":
		action = "Alla rotonda imbocca"
	case "merge":
		action = "Immettiti"
	case "fork":
		if dirLabel == "" {
			action = "Tieni la corsia"
		} else {
			action = "Tieni " + dirLabel
		}
	case "new name", "continue":
		action = "Continua"
	}

	instruction := action
	if street != "" {
		instruction = action + " su " + street
	}
	return models.RouteStepInstruction{
		Instruction:    instruction,
		DistanceMeters: dist,
		DurationSec:    dur,
		StreetName:     street,
	}
}

func computeMinTransferMarginSec(opt models.TripOption) *int {
	var margins []int
	if opt.CoincidenceSummary != nil {
		for _, tr := range opt.CoincidenceSummary.Transfers {
			margins = append(margins, tr.LiveMarginSec)
		}
	}
	var transitLegs []models.TripLeg
	for _, l := range opt.Legs {
		if l.Mode == "transit" {
			transitLegs = append(transitLegs, l)
		}
	}
	for i := 0; i < len(transitLegs)-1; i++ {
		prev := transitLegs[i]
		next := transitLegs[i+1]
		if prev.ArrivalMs != nil && next.DepartureMs != nil {
			margin := int(math.Round(float64(*next.DepartureMs-*prev.ArrivalMs) / 1000.0))
			margins = append(margins, margin)
		}
	}
	if len(margins) == 0 {
		return nil
	}
	minM := margins[0]
	for _, m := range margins[1:] {
		if m < minM {
			minM = m
		}
	}
	return &minM
}

func containsString(slice []string, target string) bool {
	for _, s := range slice {
		if s == target {
			return true
		}
	}
	return false
}

// EnrichTripOptions populates safety/assurance metadata, reliability scores,
// localized badges, and selects the single best recommended option ID.
func EnrichTripOptions(options []models.TripOption) ([]models.TripOption, string) {
	enriched := make([]models.TripOption, len(options))
	for i, raw := range options {
		opt := raw
		opt.Tags = append([]string(nil), raw.Tags...)
		if opt.Legs == nil {
			opt.Legs = []models.TripLeg{}
		}

		_, isScheduled := scheduledSummaryModes[opt.ModeSummary]
		if isScheduled {
			opt.ModeBucket = "scheduled"
		} else {
			opt.ModeBucket = "instant"
		}

		walkMin := 0.0
		if opt.WalkingDistanceMeters >= 120 {
			walkMin = math.Max(1, math.Round(opt.WalkingDistanceMeters/72.0))
		}
		opt.WalkMinutes = &walkMin

		hint := strings.TrimSpace(strings.Split(opt.Subtitle, " → ")[0])
		if hint == "" {
			hint = opt.Subtitle
		}
		opt.OriginStopHint = hint

		minMarginSec := computeMinTransferMarginSec(opt)
		opt.MinTransferMarginSec = minMarginSec

		syncStatus := ""
		if opt.CoincidenceSummary != nil {
			syncStatus = opt.CoincidenceSummary.Status
		}

		safetyLevel := "assured"
		if syncStatus == "missed" {
			safetyLevel = "missed"
		} else if syncStatus == "at_risk" || (minMarginSec != nil && *minMarginSec < 120) {
			safetyLevel = "at_risk"
		} else if syncStatus == "tight" || (minMarginSec != nil && *minMarginSec < 300) {
			safetyLevel = "tight"
		}
		opt.SafetyLevel = safetyLevel

		hasLive := opt.HasLiveData != nil && *opt.HasLiveData
		reliability := 85
		if hasLive {
			reliability = 95
		}
		if opt.Transfers == 0 {
			reliability += 3
		}
		if opt.Transfers > 1 {
			reliability -= (opt.Transfers - 1) * 5
		}
		switch safetyLevel {
		case "tight":
			reliability -= 16
		case "at_risk":
			reliability -= 34
		case "missed":
			reliability -= 56
		}
		if syncStatus == "rescued" {
			reliability -= 8
		}
		if reliability < 25 {
			reliability = 25
		} else if reliability > 99 {
			reliability = 99
		}
		opt.ReliabilityPct = &reliability

		switch {
		case !isScheduled:
			if opt.ModeSummary == "car_park" && opt.SelectedParking != nil {
				free := 0
				if opt.SelectedParking.FreeSpots != nil {
					free = *opt.SelectedParking.FreeSpots
				}
				opt.SafetyBadge = fmt.Sprintf("%d posti liberi", free)
			} else if hasLive {
				opt.SafetyBadge = "Live pronto"
			} else {
				opt.SafetyBadge = "Autonomo"
			}
		case safetyLevel == "missed":
			opt.SafetyBadge = "Coincidenza persa"
		case safetyLevel == "at_risk":
			m := 1
			if minMarginSec != nil {
				m = int(math.Round(float64(*minMarginSec) / 60.0))
				if m < 0 {
					m = 0
				}
			}
			opt.SafetyBadge = fmt.Sprintf("A rischio · %dm cambio", m)
		case safetyLevel == "tight":
			m := 3
			if minMarginSec != nil {
				m = int(math.Round(float64(*minMarginSec) / 60.0))
				if m < 1 {
					m = 1
				}
			}
			opt.SafetyBadge = fmt.Sprintf("Cambio stretto · %dm", m)
		case syncStatus == "rescued":
			opt.SafetyBadge = "Recuperato"
		case opt.Transfers == 0:
			if hasLive {
				opt.SafetyBadge = "Diretto · Live"
			} else {
				opt.SafetyBadge = "Diretto"
			}
		case minMarginSec != nil:
			m := int(math.Round(float64(*minMarginSec) / 60.0))
			if m < 5 {
				m = 5
			}
			opt.SafetyBadge = fmt.Sprintf("Sicuro · +%dm cambio", m)
		default:
			opt.SafetyBadge = "Sicuro"
		}

		enriched[i] = opt
	}

	if len(enriched) == 0 {
		return enriched, ""
	}

	ptrs := make([]*models.TripOption, len(enriched))
	for i := range enriched {
		ptrs[i] = &enriched[i]
	}

	fastestSorted := append([]*models.TripOption(nil), ptrs...)
	sort.SliceStable(fastestSorted, func(i, j int) bool {
		return fastestSorted[i].TotalDurationSec < fastestSorted[j].TotalDurationSec
	})
	if len(fastestSorted) > 0 && !containsString(fastestSorted[0].Tags, "fastest") {
		fastestSorted[0].Tags = append(fastestSorted[0].Tags, "fastest")
	}

	var assuredTransit []*models.TripOption
	var allAssured []*models.TripOption
	for _, p := range ptrs {
		if p.SafetyLevel == "assured" {
			allAssured = append(allAssured, p)
			if p.ModeBucket == "scheduled" {
				assuredTransit = append(assuredTransit, p)
			}
		}
	}
	safestPool := assuredTransit
	if len(safestPool) == 0 {
		safestPool = allAssured
	}
	if len(safestPool) > 0 {
		sort.SliceStable(safestPool, func(i, j int) bool {
			a, b := safestPool[i], safestPool[j]
			ra, rb := 0, 0
			if a.ReliabilityPct != nil {
				ra = *a.ReliabilityPct
			}
			if b.ReliabilityPct != nil {
				rb = *b.ReliabilityPct
			}
			if ra != rb {
				return ra > rb
			}
			if a.Transfers != b.Transfers {
				return a.Transfers < b.Transfers
			}
			return a.TotalDurationSec < b.TotalDurationSec
		})
		if !containsString(safestPool[0].Tags, "safest") {
			safestPool[0].Tags = append(safestPool[0].Tags, "safest")
		}
	}

	safetyPenaltySec := map[string]float64{
		"assured": 0,
		"tight":   900,
		"at_risk": 2400,
		"missed":  4800,
	}
	var recPool []*models.TripOption
	for _, p := range ptrs {
		if p.ModeBucket == "scheduled" {
			recPool = append(recPool, p)
		}
	}
	if len(recPool) == 0 {
		recPool = ptrs
	}
	sort.SliceStable(recPool, func(i, j int) bool {
		a, b := recPool[i], recPool[j]
		score := func(o *models.TripOption) float64 {
			lvl := o.SafetyLevel
			if lvl == "" {
				lvl = "assured"
			}
			liveBonus := 0.0
			if o.HasLiveData != nil && *o.HasLiveData {
				liveBonus = 120.0
			}
			return o.TotalDurationSec + safetyPenaltySec[lvl] + float64(o.Transfers)*240.0 - liveBonus
		}
		return score(a) < score(b)
	})

	recommendedID := ""
	if len(recPool) > 0 {
		recommended := recPool[0]
		recommendedID = recommended.ID
		if recommended.SafetyLevel == "assured" {
			recommended.RecommendationLabel = "Consigliato · Sicuro"
		} else {
			recommended.RecommendationLabel = "Consigliato"
		}
	}

	return enriched, recommendedID
}

// ComputeAvailableModes builds the mode filter tabs and counts for the response.
func ComputeAvailableModes(options []models.TripOption) []models.ModeAvailabilityTab {
	tabs := []models.ModeAvailabilityTab{
		{ID: "all", Label: fmt.Sprintf("Tutte (%d)", len(options)), Count: len(options)},
	}
	transitCount, trainCount, carCount, bikeCount, walkCount := 0, 0, 0, 0, 0
	for _, o := range options {
		switch o.ModeSummary {
		case "transit", "multimodal":
			transitCount++
		case "train":
			transitCount++
			trainCount++
		case "car", "car_park":
			carCount++
		case "bike", "micromobility":
			bikeCount++
		case "walk":
			walkCount++
		}
	}
	if transitCount > 0 {
		tabs = append(tabs, models.ModeAvailabilityTab{ID: "transit", Label: "Mezzi", Count: transitCount})
	}
	if trainCount > 0 {
		tabs = append(tabs, models.ModeAvailabilityTab{ID: "train", Label: "Treni", Count: trainCount})
	}
	if carCount > 0 {
		tabs = append(tabs, models.ModeAvailabilityTab{ID: "car", Label: "Auto", Count: carCount})
	}
	if bikeCount > 0 {
		tabs = append(tabs, models.ModeAvailabilityTab{ID: "bike", Label: "Bici", Count: bikeCount})
	}
	if walkCount > 0 {
		tabs = append(tabs, models.ModeAvailabilityTab{ID: "walk", Label: "Piedi", Count: walkCount})
	}
	return tabs
}

// RankAndFilterTripOptions filters by mode and sorts according to the requested sort tab.
func RankAndFilterTripOptions(
	options []models.TripOption,
	sortMode string,
	modeFilter string,
	recommendedOptionID string,
) []models.TripOption {
	if sortMode == "" {
		sortMode = "recommended"
	}
	if modeFilter == "" {
		modeFilter = "all"
	}

	filtered := make([]models.TripOption, 0, len(options))
	for _, opt := range options {
		include := false
		switch modeFilter {
		case "all":
			include = true
		case "transit":
			include = opt.ModeSummary == "transit" || opt.ModeSummary == "train" || opt.ModeSummary == "multimodal"
		case "train":
			include = opt.ModeSummary == "train"
		case "car":
			include = opt.ModeSummary == "car" || opt.ModeSummary == "car_park"
		case "bike":
			include = opt.ModeSummary == "bike" || opt.ModeSummary == "micromobility"
		case "walk":
			include = opt.ModeSummary == "walk"
		default:
			include = true
		}
		if include {
			filtered = append(filtered, opt)
		}
	}

	safetyRankMap := map[string]int{
		"assured": 0,
		"tight":   1,
		"at_risk": 2,
		"missed":  3,
	}
	getSafetyRank := func(o models.TripOption) int {
		if o.SafetyLevel == "" {
			return 0
		}
		return safetyRankMap[o.SafetyLevel]
	}
	getBikeTier := func(o models.TripOption) int {
		if modeFilter == "all" && sortMode != "greenest" && (o.ModeSummary == "bike" || o.ModeSummary == "micromobility") {
			return 1
		}
		return 0
	}
	getDepMs := func(o models.TripOption) int64 {
		if o.DepartureMs <= 0 {
			return math.MaxInt64
		}
		return o.DepartureMs
	}
	getRel := func(o models.TripOption) int {
		if o.ReliabilityPct != nil {
			return *o.ReliabilityPct
		}
		return 0
	}
	getCost := func(o models.TripOption) float64 {
		if o.EstimatedCostEur != nil {
			return *o.EstimatedCostEur
		}
		return 999.0
	}
	getCO2 := func(o models.TripOption) float64 {
		if o.Co2Grams != nil {
			return *o.Co2Grams
		}
		return 99999.0
	}

	sort.SliceStable(filtered, func(i, j int) bool {
		a, b := filtered[i], filtered[j]
		tierDiff := getBikeTier(a) - getBikeTier(b)
		if tierDiff != 0 {
			return tierDiff < 0
		}

		switch sortMode {
		case "safest":
			if sa, sb := getSafetyRank(a), getSafetyRank(b); sa != sb {
				return sa < sb
			}
			if ra, rb := getRel(a), getRel(b); ra != rb {
				return ra > rb
			}
			if a.Transfers != b.Transfers {
				return a.Transfers < b.Transfers
			}
			return a.TotalDurationSec < b.TotalDurationSec
		case "fastest":
			if a.TotalDurationSec != b.TotalDurationSec {
				return a.TotalDurationSec < b.TotalDurationSec
			}
			return getSafetyRank(a) < getSafetyRank(b)
		case "departure":
			if da, db := getDepMs(a), getDepMs(b); da != db {
				return da < db
			}
			return a.TotalDurationSec < b.TotalDurationSec
		case "cheapest":
			if ca, cb := getCost(a), getCost(b); ca != cb {
				return ca < cb
			}
			return a.TotalDurationSec < b.TotalDurationSec
		case "fewest_transfers":
			if a.Transfers != b.Transfers {
				return a.Transfers < b.Transfers
			}
			if sa, sb := getSafetyRank(a), getSafetyRank(b); sa != sb {
				return sa < sb
			}
			return a.TotalDurationSec < b.TotalDurationSec
		case "greenest":
			if ca, cb := getCO2(a), getCO2(b); ca != cb {
				return ca < cb
			}
			return a.TotalDurationSec < b.TotalDurationSec
		default: // "recommended"
			aRec := 1
			if a.ID == recommendedOptionID {
				aRec = 0
			}
			bRec := 1
			if b.ID == recommendedOptionID {
				bRec = 0
			}
			if aRec != bRec {
				return aRec < bRec
			}
			if sa, sb := getSafetyRank(a), getSafetyRank(b); sa != sb {
				return sa < sb
			}
			if da, db := getDepMs(a), getDepMs(b); da != db {
				return da < db
			}
			return a.TotalDurationSec < b.TotalDurationSec
		}
	})

	return filtered
}

func (s *TripPlannerService) fetchOSRMRoute(
	ctx context.Context,
	profile string,
	from, to models.TripPlannerPoint,
) *osrmRouteResult {
	if !s.allowRemoteOSRM {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}

	baseURL := s.osrmURLs.Driving
	switch profile {
	case "cycling":
		baseURL = s.osrmURLs.Cycling
	case "foot":
		baseURL = s.osrmURLs.Foot
	}

	coords := fmt.Sprintf("%.6f,%.6f;%.6f,%.6f", from.Lon, from.Lat, to.Lon, to.Lat)
	reqURL := fmt.Sprintf("%s/%s?overview=full&geometries=geojson&steps=true", baseURL, coords)

	reqCtx, cancel := context.WithTimeout(ctx, osrmRequestTimeout)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, reqURL, nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", "LiveTracking/1.0 (+planner)")

	resp, err := s.httpClient.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil
	}

	body, err := io.ReadAll(io.LimitReader(resp.Body, 4*1024*1024))
	if err != nil {
		return nil
	}

	var parsed struct {
		Routes []struct {
			Distance float64 `json:"distance"`
			Duration float64 `json:"duration"`
			Geometry struct {
				Coordinates [][]float64 `json:"coordinates"`
			} `json:"geometry"`
			Legs []struct {
				Steps []rawOSRMStep `json:"steps"`
			} `json:"legs"`
		} `json:"routes"`
	}
	if err := json.Unmarshal(body, &parsed); err != nil || len(parsed.Routes) == 0 {
		return nil
	}
	route := parsed.Routes[0]
	if len(route.Geometry.Coordinates) == 0 {
		return nil
	}

	shape := make([]models.CoordPair, 0, len(route.Geometry.Coordinates))
	for _, pt := range route.Geometry.Coordinates {
		if len(pt) >= 2 && geo.IsFinite(pt[0]) && geo.IsFinite(pt[1]) {
			shape = append(shape, models.CoordPair{pt[1], pt[0]})
		}
	}
	if len(shape) == 0 {
		return nil
	}

	var steps []models.RouteStepInstruction
	if len(route.Legs) > 0 {
		rawSteps := route.Legs[0].Steps
		if len(rawSteps) > 28 {
			rawSteps = rawSteps[:28]
		}
		for _, rs := range rawSteps {
			st := translateOSRMStep(rs)
			if st.DistanceMeters > 0 || strings.Contains(st.Instruction, "Arrivo") {
				steps = append(steps, st)
			}
		}
	}

	distanceMeters := math.Round(route.Distance)
	durationSec := math.Round(route.Duration)
	// Public OSRM demo serves car speeds on /cycling and /foot; enforce realistic human pace.
	if profile == "cycling" {
		realisticBikeSec := math.Max(120, math.Round(distanceMeters/4.03)+60)
		durationSec = math.Max(durationSec, realisticBikeSec)
	} else if profile == "foot" {
		realisticWalkSec := math.Max(60, math.Round(distanceMeters/1.32))
		durationSec = math.Max(durationSec, realisticWalkSec)
	}

	return &osrmRouteResult{
		DistanceMeters: distanceMeters,
		DurationSec:    durationSec,
		Shape:          shape,
		Steps:          steps,
	}
}

func (s *TripPlannerService) getNearbyLiveParkings(to models.TripPlannerPoint) ([]models.ParkingRecord, string) {
	if s.parkings == nil {
		return nil, "none"
	}
	resp := s.parkings.GetParkingsInBounds(models.BoundingBox{
		MinLat: to.Lat - 0.014,
		MaxLat: to.Lat + 0.014,
		MinLon: to.Lon - 0.018,
		MaxLon: to.Lon + 0.018,
	}, 40)

	var filtered []models.ParkingRecord
	for _, p := range resp.Parkings {
		if p.FreeSpots != nil && *p.FreeSpots > 0 {
			filtered = append(filtered, p)
		}
	}
	sort.SliceStable(filtered, func(i, j int) bool {
		return geo.HaversineMeters(to.Lat, to.Lon, filtered[i].Lat, filtered[i].Lon) <
			geo.HaversineMeters(to.Lat, to.Lon, filtered[j].Lat, filtered[j].Lon)
	})
	if len(filtered) > 3 {
		filtered = filtered[:3]
	}

	if len(filtered) == 0 {
		return nil, "none"
	}
	var sigParts []string
	for _, p := range filtered {
		free := 0
		if p.FreeSpots != nil {
			free = *p.FreeSpots
		}
		walkDist := math.Round(geo.HaversineMeters(p.Lat, p.Lon, to.Lat, to.Lon))
		if walkDist <= 1400 {
			sigParts = append(sigParts, fmt.Sprintf("%s:%d", p.ID, free))
		}
	}
	if len(sigParts) == 0 {
		return filtered, "far"
	}
	return filtered, strings.Join(sigParts, "|")
}

func (s *TripPlannerService) getCachedPlan(key string, now time.Time) (planCacheEntry, bool) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	entry, ok := s.planCache[key]
	if !ok {
		return planCacheEntry{}, false
	}
	if !entry.expiresAt.After(now) {
		delete(s.planCache, key)
		return planCacheEntry{}, false
	}
	return entry, true
}

func (s *TripPlannerService) setCachedPlan(key string, entry planCacheEntry) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if _, exists := s.planCache[key]; !exists {
		s.cacheOrder = append(s.cacheOrder, key)
	}
	s.planCache[key] = entry
	for len(s.planCache) > planCacheMaxEntries && len(s.cacheOrder) > 0 {
		oldest := s.cacheOrder[0]
		s.cacheOrder = s.cacheOrder[1:]
		delete(s.planCache, oldest)
	}
}

func roundTo2(v float64) float64 {
	return math.Round(v*100.0) / 100.0
}

func boolPtr(v bool) *bool        { return &v }
func floatPtr(v float64) *float64 { return &v }
func intPtr(v int) *int           { return &v }
func int64Ptr(v int64) *int64     { return &v }

// PlanTrip computes multi-modal A->B options across transit, rail, car, live car+park, bike,
// micromobility sharing, and walking. Flight options are disabled.
func (s *TripPlannerService) PlanTrip(
	ctx context.Context,
	from, to models.TripPlannerPoint,
	opts PlanTripOptions,
) models.TripPlanResponse {
	if ctx == nil {
		ctx = context.Background()
	}

	appliedSort := "recommended"
	if _, ok := validSortModes[opts.Sort]; ok {
		appliedSort = opts.Sort
	}
	appliedMode := "all"
	if _, ok := validModeFilters[opts.Mode]; ok {
		appliedMode = opts.Mode
	}

	nowMs := time.Now().UnixMilli()
	var arriveByMs *int64
	if opts.ArriveByMs != nil && *opts.ArriveByMs > 0 {
		val := *opts.ArriveByMs
		arriveByMs = &val
	}
	departureMs := nowMs
	if opts.DepartureMs != nil {
		departureMs = *opts.DepartureMs
	} else if arriveByMs != nil {
		candidate := *arriveByMs - 90*60_000
		if candidate > nowMs {
			departureMs = candidate
		}
	}

	// Live parking state is folded into the cache key so real-time free-spot fluctuations invalidate cleanly.
	nearbyParkings, parkingSig := s.getNearbyLiveParkings(to)

	arriveKey := "now"
	if arriveByMs != nil {
		arriveKey = fmt.Sprintf("%d", int64(math.Round(float64(*arriveByMs)/30_000.0)))
	}
	cacheKey := fmt.Sprintf(
		"%.4f:%.4f:%.4f:%.4f:%d:%s:%s",
		from.Lat, from.Lon, to.Lat, to.Lon,
		int64(math.Round(float64(departureMs)/30_000.0)),
		arriveKey,
		parkingSig,
	)

	nowTime := time.Now()
	if cached, ok := s.getCachedPlan(cacheKey, nowTime); ok {
		sorted := RankAndFilterTripOptions(cached.rawOptions, appliedSort, appliedMode, cached.recommendedOptionID)
		return models.TripPlanResponse{
			From:                   from,
			To:                     to,
			DepartureMs:            departureMs,
			ArriveByMs:             arriveByMs,
			ComputedAtMs:           int64Ptr(time.Now().UnixMilli()),
			StraightDistanceMeters: cached.straightDistanceMeters,
			RecommendedOptionID:    cached.recommendedOptionID,
			AppliedSort:            appliedSort,
			AppliedMode:            appliedMode,
			AvailableModes:         ComputeAvailableModes(cached.rawOptions),
			SortTabs:               TripSortTabs,
			Options:                sorted,
			Warnings:               cached.warnings,
		}
	}

	straightDistanceMeters := math.Round(geo.HaversineMeters(from.Lat, from.Lon, to.Lat, to.Lon))
	if straightDistanceMeters < 35 {
		return models.TripPlanResponse{
			From:                   from,
			To:                     to,
			DepartureMs:            departureMs,
			ArriveByMs:             arriveByMs,
			ComputedAtMs:           int64Ptr(time.Now().UnixMilli()),
			StraightDistanceMeters: straightDistanceMeters,
			AppliedSort:            appliedSort,
			AppliedMode:            appliedMode,
			AvailableModes:         []models.ModeAvailabilityTab{},
			SortTabs:               TripSortTabs,
			Options:                []models.TripOption{},
			Warnings:               []string{"Origine e destinazione coincidono quasi sullo stesso punto."},
		}
	}

	fromLabel := from.Name
	if fromLabel == "" {
		fromLabel = "Partenza"
	}
	toLabel := to.Name
	if toLabel == "" {
		toLabel = "Destinazione"
	}
	distKm := straightDistanceMeters / 1000.0

	var (
		transitOpts    []models.TripOption
		transitAttempt bool
		transitOK      bool
		driveRes       *osrmRouteResult
		bikeRes        *osrmRouteResult
		walkRes        *osrmRouteResult
		sharingResp    models.MicromobilityResponse
		hasSharing     bool
		fuelStation    models.FuelStationRecord
		hasFuel        bool
	)

	var wg sync.WaitGroup

	type transitResult struct {
		opts []models.TripOption
		err  error
	}
	var transitCh chan transitResult
	transitDeadline := time.Now().Add(transitColdBudget)
	if s.transit != nil {
		transitAttempt = true
		transitCh = make(chan transitResult, 1)
		// Detach from the request context so a cold GTFS download keeps warming the cache
		// even when the HTTP response is returned early (next plan is then instant).
		bgCtx, bgCancel := context.WithTimeout(context.WithoutCancel(ctx), transitBackgroundMax)
		go func() {
			defer bgCancel()
			optsList, err := s.transit.QueryTransitItineraries(bgCtx, from, to, departureMs, TransitQueryOptions{
				MaxOptions: 16,
				ArriveByMs: arriveByMs,
			})
			transitCh <- transitResult{opts: optsList, err: err}
		}()
	}

	wg.Add(1)
	go func() {
		defer wg.Done()
		driveRes = s.fetchOSRMRoute(ctx, "driving", from, to)
	}()

	if distKm <= 30 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			bikeRes = s.fetchOSRMRoute(ctx, "cycling", from, to)
		}()
	}

	if distKm <= 15 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			walkRes = s.fetchOSRMRoute(ctx, "foot", from, to)
		}()
	}

	if distKm <= 25 && s.micromobility != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sharingResp = s.micromobility.GetItemsInBounds(ctx, models.BoundingBox{
				MinLat: from.Lat - 0.008,
				MaxLat: from.Lat + 0.008,
				MinLon: from.Lon - 0.011,
				MaxLon: from.Lon + 0.011,
			}, 30)
			hasSharing = true
		}()
	}

	if s.fuel != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			fuelStation, hasFuel = s.fuel.FindNearestStation(from.Lat, from.Lon, 8_000)
		}()
	}

	wg.Wait()

	// Bound the transit leg on cold GTFS caches: respond with car/bike/walk options instead of hanging.
	if transitCh != nil {
		remaining := time.Until(transitDeadline)
		if remaining < 0 {
			remaining = 0
		}
		timer := time.NewTimer(remaining)
		select {
		case r := <-transitCh:
			if r.err == nil {
				transitOK = true
				transitOpts = r.opts
			}
		case <-timer.C:
			// Leave transitOK=false: cold feed keeps loading in background.
		}
		timer.Stop()
	}

	var allOptions []models.TripOption

	// 1. Public Transit + Rail options
	if transitOK && len(transitOpts) > 0 {
		allOptions = append(allOptions, transitOpts...)
	}

	// 2. Car + Parking + MIMIT fuel cost estimate
	driveFactor := 1.22
	if distKm < 10 {
		driveFactor = 1.32
	}
	driveFallbackDist := math.Round(straightDistanceMeters * driveFactor)
	driveSpeedMs := 8.2
	if distKm > 40 {
		driveSpeedMs = 23.5
	} else if distKm > 10 {
		driveSpeedMs = 13.5
	}
	driveFallbackDur := math.Max(120, math.Round(driveFallbackDist/driveSpeedMs))

	driveData := osrmRouteResult{
		DistanceMeters: driveFallbackDist,
		DurationSec:    driveFallbackDur,
		Shape:          buildCurvedOrDirectLine(from.Lat, from.Lon, to.Lat, to.Lon),
		Steps: []models.RouteStepInstruction{
			{
				Instruction:    fmt.Sprintf("Percorso stradale stimato verso %s", toLabel),
				DistanceMeters: driveFallbackDist,
				DurationSec:    driveFallbackDur,
			},
		},
	}
	if driveRes != nil {
		driveData = *driveRes
	}

	driveKm := driveData.DistanceMeters / 1000.0
	avgPricePerLiter := 1.829
	if hasFuel {
		for _, p := range fuelStation.Prices {
			if strings.Contains(strings.ToLower(p.Fuel), "benzina") {
				avgPricePerLiter = p.Price
				break
			}
		}
	}
	litersUsed := roundTo2((driveKm / 100.0) * 6.4)
	fuelCostEur := roundTo2(litersUsed * avgPricePerLiter)

	var parkingSuggestions []models.ParkingRecord
	if len(nearbyParkings) > 0 {
		parkingSuggestions = append([]models.ParkingRecord(nil), nearbyParkings...)
	}

	allOptions = append(allOptions, models.TripOption{
		ID:                    "car-direct",
		ModeSummary:           "car",
		Title:                 "In Auto",
		Subtitle:              fmt.Sprintf("%.1f km · Carburante ~%.2f €", driveKm, fuelCostEur),
		TotalDurationSec:      driveData.DurationSec,
		TotalDistanceMeters:   driveData.DistanceMeters,
		WalkingDistanceMeters: 0,
		Transfers:             0,
		DepartureMs:           departureMs,
		ArrivalMs:             departureMs + int64(driveData.DurationSec)*1000,
		EstimatedCostEur:      floatPtr(fuelCostEur),
		Co2Grams:              floatPtr(math.Round(driveKm * 138)),
		HasLiveData:           boolPtr(hasFuel),
		Tags:                  []string{"direct"},
		ParkingSuggestions:    parkingSuggestions,
		FuelEstimate: &models.FuelEstimate{
			FuelType:         "Benzina",
			Liters:           litersUsed,
			EstimatedEur:     fuelCostEur,
			AvgPricePerLiter: avgPricePerLiter,
		},
		Legs: []models.TripLeg{
			{
				Mode:           "car",
				FromName:       fromLabel,
				ToName:         toLabel,
				FromLat:        from.Lat,
				FromLon:        from.Lon,
				ToLat:          to.Lat,
				ToLon:          to.Lon,
				DistanceMeters: driveData.DistanceMeters,
				DurationSec:    driveData.DurationSec,
				DepartureMs:    int64Ptr(departureMs),
				ArrivalMs:      int64Ptr(departureMs + int64(driveData.DurationSec)*1000),
				Shape:          driveData.Shape,
				Steps:          driveData.Steps,
			},
		},
	})

	// Dedicated Car + Live Public Parking option ONLY when live real-time spots are available near destination
	if len(nearbyParkings) > 0 {
		bestP := nearbyParkings[0]
		freeSpots := 0
		if bestP.FreeSpots != nil {
			freeSpots = *bestP.FreeSpots
		}
		walkFromP := math.Round(geo.HaversineMeters(bestP.Lat, bestP.Lon, to.Lat, to.Lon))
		if freeSpots > 0 && walkFromP <= 1400 {
			parkOSRM := s.fetchOSRMRoute(ctx, "driving", from, models.TripPlannerPoint{
				Lat:  bestP.Lat,
				Lon:  bestP.Lon,
				Name: bestP.Name,
			})
			parkDrive := osrmRouteResult{
				DistanceMeters: driveData.DistanceMeters,
				DurationSec:    driveData.DurationSec + 60,
				Shape:          buildCurvedOrDirectLine(from.Lat, from.Lon, bestP.Lat, bestP.Lon),
				Steps:          driveData.Steps,
			}
			if parkOSRM != nil {
				parkDrive = *parkOSRM
			}

			parkingSearchSec := EstimateParkingSearchSec(freeSpots)
			searchMin := int(math.Round(float64(parkingSearchSec) / 60.0))
			if searchMin < 1 {
				searchMin = 1
			}
			finalWalkSec := 0.0
			if walkFromP >= 25 {
				finalWalkSec = math.Max(30, math.Round(walkFromP/1.32))
			}
			totalParkDur := parkDrive.DurationSec + float64(parkingSearchSec) + finalWalkSec

			parkLegs := []models.TripLeg{
				{
					Mode:           "car",
					FromName:       fromLabel,
					ToName:         bestP.Name,
					FromLat:        from.Lat,
					FromLon:        from.Lon,
					ToLat:          bestP.Lat,
					ToLon:          bestP.Lon,
					DistanceMeters: parkDrive.DistanceMeters,
					DurationSec:    parkDrive.DurationSec,
					DepartureMs:    int64Ptr(departureMs),
					ArrivalMs:      int64Ptr(departureMs + int64(parkDrive.DurationSec)*1000),
					Shape:          parkDrive.Shape,
					Steps:          parkDrive.Steps,
				},
			}
			if finalWalkSec > 0 {
				walkDepMs := departureMs + int64(parkDrive.DurationSec+float64(parkingSearchSec))*1000
				parkLegs = append(parkLegs, models.TripLeg{
					Mode:           "walk",
					FromName:       bestP.Name,
					ToName:         toLabel,
					FromLat:        bestP.Lat,
					FromLon:        bestP.Lon,
					ToLat:          to.Lat,
					ToLon:          to.Lon,
					DistanceMeters: walkFromP,
					DurationSec:    finalWalkSec,
					DepartureMs:    int64Ptr(walkDepMs),
					ArrivalMs:      int64Ptr(departureMs + int64(totalParkDur)*1000),
					Shape: []models.CoordPair{
						{bestP.Lat, bestP.Lon},
						{to.Lat, to.Lon},
					},
				})
			}

			walkSuffix := ""
			if walkFromP >= 25 {
				walkSuffix = fmt.Sprintf(" · %.0fm a piedi", walkFromP)
			}
			selectedCopy := bestP
			allOptions = append(allOptions, models.TripOption{
				ID:                    "car-park-" + bestP.ID,
				ModeSummary:           "car_park",
				Title:                 "Auto + Parcheggio " + bestP.Name,
				Subtitle:              fmt.Sprintf("%d posti liberi · +%d min ricerca posto%s", freeSpots, searchMin, walkSuffix),
				TotalDurationSec:      totalParkDur,
				TotalDistanceMeters:   parkDrive.DistanceMeters + walkFromP,
				WalkingDistanceMeters: walkFromP,
				Transfers:             1,
				DepartureMs:           departureMs,
				ArrivalMs:             departureMs + int64(totalParkDur)*1000,
				EstimatedCostEur:      floatPtr(fuelCostEur),
				Co2Grams:              floatPtr(math.Round((parkDrive.DistanceMeters / 1000.0) * 138)),
				HasLiveData:           boolPtr(true),
				Tags:                  []string{"live"},
				ParkingSearchSec:      intPtr(parkingSearchSec),
				SelectedParking:       &selectedCopy,
				ParkingSuggestions:    parkingSuggestions,
				FuelEstimate: &models.FuelEstimate{
					FuelType:         "Benzina",
					Liters:           litersUsed,
					EstimatedEur:     fuelCostEur,
					AvgPricePerLiter: avgPricePerLiter,
				},
				Legs: parkLegs,
			})
		}
	}

	// 3. Bike & Live GBFS Sharing
	if distKm <= 25 {
		bikeFallbackDist := math.Round(straightDistanceMeters * 1.24)
		bikeData := osrmRouteResult{
			DistanceMeters: bikeFallbackDist,
			DurationSec:    math.Max(120, math.Round(bikeFallbackDist/4.03)+60), // ~14.5 km/h urban bike pace
			Shape:          buildCurvedOrDirectLine(from.Lat, from.Lon, to.Lat, to.Lon),
		}
		if bikeRes != nil {
			bikeData = *bikeRes
		}

		allOptions = append(allOptions, models.TripOption{
			ID:                    "bike-direct",
			ModeSummary:           "bike",
			Title:                 "In Bicicletta",
			Subtitle:              fmt.Sprintf("%.1f km · 0 emissioni CO₂", bikeData.DistanceMeters/1000.0),
			TotalDurationSec:      bikeData.DurationSec,
			TotalDistanceMeters:   bikeData.DistanceMeters,
			WalkingDistanceMeters: 0,
			Transfers:             0,
			DepartureMs:           departureMs,
			ArrivalMs:             departureMs + int64(bikeData.DurationSec)*1000,
			EstimatedCostEur:      floatPtr(0),
			Co2Grams:              floatPtr(0),
			Tags:                  []string{"greenest", "direct"},
			Legs: []models.TripLeg{
				{
					Mode:           "bike",
					FromName:       fromLabel,
					ToName:         toLabel,
					FromLat:        from.Lat,
					FromLon:        from.Lon,
					ToLat:          to.Lat,
					ToLon:          to.Lon,
					DistanceMeters: bikeData.DistanceMeters,
					DurationSec:    bikeData.DurationSec,
					DepartureMs:    int64Ptr(departureMs),
					ArrivalMs:      int64Ptr(departureMs + int64(bikeData.DurationSec)*1000),
					Shape:          bikeData.Shape,
					Steps:          bikeData.Steps,
				},
			},
		})

		if hasSharing && distKm <= 12 {
			var sharingItems []models.MicromobilityRecord
			for _, it := range sharingResp.Items {
				hasBikes := it.Category != "station" || (it.FreeBikes != nil && *it.FreeBikes > 0)
				if hasBikes && geo.HaversineMeters(from.Lat, from.Lon, it.Lat, it.Lon) <= 750 {
					sharingItems = append(sharingItems, it)
				}
			}
			sort.SliceStable(sharingItems, func(i, j int) bool {
				return geo.HaversineMeters(from.Lat, from.Lon, sharingItems[i].Lat, sharingItems[i].Lon) <
					geo.HaversineMeters(from.Lat, from.Lon, sharingItems[j].Lat, sharingItems[j].Lon)
			})

			if len(sharingItems) > 0 {
				sItem := sharingItems[0]
				walkToVehicleM := math.Round(geo.HaversineMeters(from.Lat, from.Lon, sItem.Lat, sItem.Lon))
				walkSec := 0.0
				if walkToVehicleM > 25 {
					walkSec = math.Round(walkToVehicleM / 1.32)
				}
				rideDistM := math.Round(geo.HaversineMeters(sItem.Lat, sItem.Lon, to.Lat, to.Lon) * 1.24)
				rideSec := math.Max(120, math.Round(rideDistM/4.45)+60) // ~16.0 km/h + unlock overhead
				totalSharingSec := walkSec + rideSec
				estCost := roundTo2(1.0 + (rideSec/60.0)*0.25)

				batLabel := ""
				if sItem.BatteryPct != nil {
					batLabel = fmt.Sprintf(" · batteria %.0f%%", *sItem.BatteryPct)
				}

				var sharingLegs []models.TripLeg
				if walkSec > 0 {
					sharingLegs = append(sharingLegs, models.TripLeg{
						Mode:           "walk",
						FromName:       fromLabel,
						ToName:         fmt.Sprintf("%s (%.0fm)", sItem.Operator, walkToVehicleM),
						FromLat:        from.Lat,
						FromLon:        from.Lon,
						ToLat:          sItem.Lat,
						ToLon:          sItem.Lon,
						DistanceMeters: walkToVehicleM,
						DurationSec:    walkSec,
						DepartureMs:    int64Ptr(departureMs),
						ArrivalMs:      int64Ptr(departureMs + int64(walkSec)*1000),
						Shape: []models.CoordPair{
							{from.Lat, from.Lon},
							{sItem.Lat, sItem.Lon},
						},
					})
				}
				rideFromName := sItem.Name
				if rideFromName == "" {
					rideFromName = sItem.Operator
				}
				sharingLegs = append(sharingLegs, models.TripLeg{
					Mode:           "micromobility",
					FromName:       rideFromName,
					ToName:         toLabel,
					FromLat:        sItem.Lat,
					FromLon:        sItem.Lon,
					ToLat:          to.Lat,
					ToLon:          to.Lon,
					DistanceMeters: rideDistM,
					DurationSec:    rideSec,
					DepartureMs:    int64Ptr(departureMs + int64(walkSec)*1000),
					ArrivalMs:      int64Ptr(departureMs + int64(totalSharingSec)*1000),
					Operator:       sItem.Operator,
					Shape:          buildCurvedOrDirectLine(sItem.Lat, sItem.Lon, to.Lat, to.Lon),
				})

				sItemCopy := sItem
				allOptions = append(allOptions, models.TripOption{
					ID:                    "sharing-" + sItem.ID,
					ModeSummary:           "micromobility",
					Title:                 sItem.Operator + " Sharing",
					Subtitle:              fmt.Sprintf("A %.0fm da te%s · ~%.2f €", walkToVehicleM, batLabel, estCost),
					TotalDurationSec:      totalSharingSec,
					TotalDistanceMeters:   walkToVehicleM + rideDistM,
					WalkingDistanceMeters: walkToVehicleM,
					Transfers:             0,
					DepartureMs:           departureMs,
					ArrivalMs:             departureMs + int64(totalSharingSec)*1000,
					EstimatedCostEur:      floatPtr(estCost),
					Co2Grams:              floatPtr(math.Round((rideDistM / 1000.0) * 8)),
					HasLiveData:           boolPtr(true),
					SharingSuggestion:     &sItemCopy,
					Tags:                  []string{"live", "greenest"},
					Legs:                  sharingLegs,
				})
			}
		}
	}

	// 4. Walking option (up to 14 km)
	if distKm <= 14 {
		walkFallbackDist := math.Round(straightDistanceMeters * 1.18)
		walkData := osrmRouteResult{
			DistanceMeters: walkFallbackDist,
			DurationSec:    math.Max(60, math.Round(walkFallbackDist/1.32)), // ~4.75 km/h
			Shape:          buildCurvedOrDirectLine(from.Lat, from.Lon, to.Lat, to.Lon),
		}
		if walkRes != nil {
			walkData = *walkRes
		}

		allOptions = append(allOptions, models.TripOption{
			ID:                    "walk-direct",
			ModeSummary:           "walk",
			Title:                 "A Piedi",
			Subtitle:              fmt.Sprintf("%.1f km · ~%.0f kcal", walkData.DistanceMeters/1000.0, math.Round(walkData.DistanceMeters*0.055)),
			TotalDurationSec:      walkData.DurationSec,
			TotalDistanceMeters:   walkData.DistanceMeters,
			WalkingDistanceMeters: walkData.DistanceMeters,
			Transfers:             0,
			DepartureMs:           departureMs,
			ArrivalMs:             departureMs + int64(walkData.DurationSec)*1000,
			EstimatedCostEur:      floatPtr(0),
			Co2Grams:              floatPtr(0),
			Tags:                  []string{"greenest", "cheapest", "direct"},
			Legs: []models.TripLeg{
				{
					Mode:           "walk",
					FromName:       fromLabel,
					ToName:         toLabel,
					FromLat:        from.Lat,
					FromLon:        from.Lon,
					ToLat:          to.Lat,
					ToLon:          to.Lon,
					DistanceMeters: walkData.DistanceMeters,
					DurationSec:    walkData.DurationSec,
					DepartureMs:    int64Ptr(departureMs),
					ArrivalMs:      int64Ptr(departureMs + int64(walkData.DurationSec)*1000),
					Shape:          walkData.Shape,
					Steps:          walkData.Steps,
				},
			},
		})
	}

	// 5. Flight option is intentionally disabled.

	// Apply best KPI tags across all computed options
	if len(allOptions) > 0 {
		optPtrs := make([]*models.TripOption, len(allOptions))
		for i := range allOptions {
			optPtrs[i] = &allOptions[i]
		}

		fastestSort := append([]*models.TripOption(nil), optPtrs...)
		sort.SliceStable(fastestSort, func(i, j int) bool {
			return fastestSort[i].TotalDurationSec < fastestSort[j].TotalDurationSec
		})
		if !containsString(fastestSort[0].Tags, "fastest") {
			fastestSort[0].Tags = append(fastestSort[0].Tags, "fastest")
		}

		var paidOptions []*models.TripOption
		var pricedOptions []*models.TripOption
		for _, p := range optPtrs {
			if p.EstimatedCostEur != nil {
				pricedOptions = append(pricedOptions, p)
				if *p.EstimatedCostEur > 0 {
					paidOptions = append(paidOptions, p)
				}
			}
		}
		cheapPool := paidOptions
		if len(cheapPool) == 0 {
			cheapPool = pricedOptions
		}
		if len(cheapPool) > 0 {
			sort.SliceStable(cheapPool, func(i, j int) bool {
				return *cheapPool[i].EstimatedCostEur < *cheapPool[j].EstimatedCostEur
			})
			if !containsString(cheapPool[0].Tags, "cheapest") {
				cheapPool[0].Tags = append(cheapPool[0].Tags, "cheapest")
			}
		}

		var greenCandidates []*models.TripOption
		for _, p := range optPtrs {
			if p.Co2Grams != nil {
				greenCandidates = append(greenCandidates, p)
			}
		}
		if len(greenCandidates) > 0 {
			sort.SliceStable(greenCandidates, func(i, j int) bool {
				return *greenCandidates[i].Co2Grams < *greenCandidates[j].Co2Grams
			})
			if !containsString(greenCandidates[0].Tags, "greenest") {
				greenCandidates[0].Tags = append(greenCandidates[0].Tags, "greenest")
			}
		}
	}

	tierRank := func(mode string) int {
		if mode == "bike" || mode == "micromobility" {
			return 1
		}
		return 0
	}
	sort.SliceStable(allOptions, func(i, j int) bool {
		a, b := allOptions[i], allOptions[j]
		if ta, tb := tierRank(a.ModeSummary), tierRank(b.ModeSummary); ta != tb {
			return ta < tb
		}
		da, db := a.DepartureMs, b.DepartureMs
		if da <= 0 {
			da = math.MaxInt64
		}
		if db <= 0 {
			db = math.MaxInt64
		}
		if da != db {
			return da < db
		}
		return a.TotalDurationSec < b.TotalDurationSec
	})

	var warnings []string
	if transitAttempt && transitOK && len(transitOpts) == 0 {
		warnings = append(warnings, "Nessuna corsa TPL/treno compatibile trovata nella finestra selezionata; mostrate tutte le altre opzioni.")
	}

	enrichedOptions, recommendedOptionID := EnrichTripOptions(allOptions)
	var finalWarnings []string
	if len(warnings) > 0 {
		finalWarnings = warnings
	}

	s.setCachedPlan(cacheKey, planCacheEntry{
		expiresAt:              time.Now().Add(planCacheTTL),
		rawOptions:             enrichedOptions,
		recommendedOptionID:    recommendedOptionID,
		warnings:               finalWarnings,
		straightDistanceMeters: straightDistanceMeters,
	})

	sortedOptions := RankAndFilterTripOptions(enrichedOptions, appliedSort, appliedMode, recommendedOptionID)

	return models.TripPlanResponse{
		From:                   from,
		To:                     to,
		DepartureMs:            departureMs,
		ArriveByMs:             arriveByMs,
		ComputedAtMs:           int64Ptr(time.Now().UnixMilli()),
		StraightDistanceMeters: straightDistanceMeters,
		RecommendedOptionID:    recommendedOptionID,
		AppliedSort:            appliedSort,
		AppliedMode:            appliedMode,
		AvailableModes:         ComputeAvailableModes(enrichedOptions),
		SortTabs:               TripSortTabs,
		Options:                sortedOptions,
		Warnings:               finalWarnings,
	}
}

// GetNearbyHub aggregates nearby transit stops with next arrivals, cheapest fuel station,
// best free parking, nearest micromobility sharing item, and nearest airport.
func (s *TripPlannerService) GetNearbyHub(ctx context.Context, lat, lon, radiusMeters float64) models.NearbyHubResponse {
	if ctx == nil {
		ctx = context.Background()
	}
	if radiusMeters <= 0 {
		radiusMeters = 850
	}
	clampedRadius := geo.Clamp(radiusMeters, 150, 3500)
	degLat := clampedRadius / 111_000.0
	degLon := clampedRadius / 75_000.0

	var (
		stops       []models.NearbyStopPin
		parkingsRes models.ParkingsResponse
		sharingRes  models.MicromobilityResponse
	)

	var wg sync.WaitGroup
	if s.transit != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			res, err := s.transit.FindStopsNear(ctx, lat, lon, clampedRadius, 6, true)
			if err == nil && res != nil {
				stops = res
			}
		}()
	}
	if s.parkings != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			parkingsRes = s.parkings.GetParkingsInBounds(models.BoundingBox{
				MinLat: lat - degLat*2,
				MaxLat: lat + degLat*2,
				MinLon: lon - degLon*2,
				MaxLon: lon + degLon*2,
			}, 40)
		}()
	}
	if s.micromobility != nil {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sharingRes = s.micromobility.GetItemsInBounds(ctx, models.BoundingBox{
				MinLat: lat - degLat,
				MaxLat: lat + degLat,
				MinLon: lon - degLon,
				MaxLon: lon + degLon,
			}, 25)
		}()
	}
	wg.Wait()

	limitStops := len(stops)
	if limitStops > 5 {
		limitStops = 5
	}
	enrichedStops := make([]models.NearbyStopPin, limitStops)
	copy(enrichedStops, stops[:limitStops])

	if s.transit != nil && limitStops > 0 {
		var arrWg sync.WaitGroup
		enrichCount := limitStops
		if enrichCount > 4 {
			enrichCount = 4
		}
		for idx := 0; idx < enrichCount; idx++ {
			arrWg.Add(1)
			go func(i int) {
				defer arrWg.Done()
				st := enrichedStops[i]
				stLat, stLon := st.Lat, st.Lon
				board, err := s.transit.GetStopArrivals(ctx, st.StopID, StopArrivalsOptions{
					FeedID: st.FeedID,
					Lat:    &stLat,
					Lon:    &stLon,
					Name:   st.StopName,
				})
				if err != nil || board == nil {
					return
				}
				var upcoming []models.StopArrivalInfo
				for _, arr := range board.Arrivals {
					if arr.IsPassed == nil || !*arr.IsPassed {
						upcoming = append(upcoming, arr)
						if len(upcoming) >= 3 {
							break
						}
					}
				}
				enrichedStops[i].NextArrivals = upcoming
			}(idx)
		}
		arrWg.Wait()
	}

	var cheapestFuel *models.NearbyCheapestFuel
	if s.fuel != nil {
		fuelBox := s.fuel.GetStationsInBounds(models.BoundingBox{
			MinLat: lat - degLat*2.5,
			MaxLat: lat + degLat*2.5,
			MinLon: lon - degLon*2.5,
			MaxLon: lon + degLon*2.5,
		}, poi.FuelQueryOptions{
			MaxStations: 60,
			SelfOnly:    true,
			FuelType:    "Benzina",
		})
		for _, st := range fuelBox.Stations {
			var chosen *models.FuelPriceEntry
			for i := range st.Prices {
				if strings.Contains(strings.ToLower(st.Prices[i].Fuel), "benzina") && st.Prices[i].IsSelf {
					chosen = &st.Prices[i]
					break
				}
			}
			if chosen == nil {
				for i := range st.Prices {
					if strings.Contains(strings.ToLower(st.Prices[i].Fuel), "benzina") {
						chosen = &st.Prices[i]
						break
					}
				}
			}
			if chosen == nil && len(st.Prices) > 0 {
				chosen = &st.Prices[0]
			}
			if chosen == nil {
				continue
			}
			if cheapestFuel == nil || chosen.Price < cheapestFuel.BestPrice {
				cheapestFuel = &models.NearbyCheapestFuel{
					Station:        st,
					BestPrice:      chosen.Price,
					FuelType:       chosen.Fuel,
					DistanceMeters: math.Round(geo.HaversineMeters(lat, lon, st.Lat, st.Lon)),
				}
			}
		}
	}

	var bestParking *models.NearbyBestParking
	var freeParkings []models.ParkingRecord
	for _, p := range parkingsRes.Parkings {
		if p.FreeSpots != nil && *p.FreeSpots > 0 {
			freeParkings = append(freeParkings, p)
		}
	}
	if len(freeParkings) > 0 {
		sort.SliceStable(freeParkings, func(i, j int) bool {
			return geo.HaversineMeters(lat, lon, freeParkings[i].Lat, freeParkings[i].Lon) <
				geo.HaversineMeters(lat, lon, freeParkings[j].Lat, freeParkings[j].Lon)
		})
		best := freeParkings[0]
		bestParking = &models.NearbyBestParking{
			Parking:        best,
			DistanceMeters: math.Round(geo.HaversineMeters(lat, lon, best.Lat, best.Lon)),
		}
	}

	var nearestSharing *models.NearbySharingItem
	var availSharing []models.MicromobilityRecord
	for _, it := range sharingRes.Items {
		if it.Category != "station" || (it.FreeBikes != nil && *it.FreeBikes > 0) {
			availSharing = append(availSharing, it)
		}
	}
	if len(availSharing) > 0 {
		sort.SliceStable(availSharing, func(i, j int) bool {
			return geo.HaversineMeters(lat, lon, availSharing[i].Lat, availSharing[i].Lon) <
				geo.HaversineMeters(lat, lon, availSharing[j].Lat, availSharing[j].Lon)
		})
		best := availSharing[0]
		nearestSharing = &models.NearbySharingItem{
			Item:           best,
			DistanceMeters: math.Round(geo.HaversineMeters(lat, lon, best.Lat, best.Lon)),
		}
	}

	var nearestAirport *models.NearbyAirportItem
	if s.airports != nil {
		airports := s.airports.GetAirportsInBounds(models.BoundingBox{
			MinLat: lat - 0.65,
			MaxLat: lat + 0.65,
			MinLon: lon - 0.9,
			MaxLon: lon + 0.9,
		})
		if len(airports) > 0 {
			sortedAp := append([]models.AirportPin(nil), airports...)
			sort.SliceStable(sortedAp, func(i, j int) bool {
				return geo.HaversineMeters(lat, lon, sortedAp[i].Lat, sortedAp[i].Lon) <
					geo.HaversineMeters(lat, lon, sortedAp[j].Lat, sortedAp[j].Lon)
			})
			closest := sortedAp[0]
			nearestAirport = &models.NearbyAirportItem{
				Airport:        closest,
				DistanceMeters: math.Round(geo.HaversineMeters(lat, lon, closest.Lat, closest.Lon)),
			}
		}
	}

	return models.NearbyHubResponse{
		Lat:            lat,
		Lon:            lon,
		Stops:          enrichedStops,
		CheapestFuel:   cheapestFuel,
		BestParking:    bestParking,
		NearestSharing: nearestSharing,
		NearestAirport: nearestAirport,
	}
}
