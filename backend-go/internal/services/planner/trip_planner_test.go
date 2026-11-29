package planner

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/store"
)

type mockTransitProvider struct {
	itinerariesFn func(ctx context.Context, from, to models.TripPlannerPoint, departureMs int64, opts TransitQueryOptions) ([]models.TripOption, error)
	nearbyFn      func(ctx context.Context, lat, lon, maxRadiusMeters float64, limit int, includeNationalRail bool) ([]models.NearbyStopPin, error)
	arrivalsFn    func(ctx context.Context, stopID string, opts StopArrivalsOptions) (*models.StopArrivalsResponse, error)
	planCalls     atomic.Int32
}

func (m *mockTransitProvider) QueryTransitItineraries(ctx context.Context, from, to models.TripPlannerPoint, departureMs int64, opts TransitQueryOptions) ([]models.TripOption, error) {
	m.planCalls.Add(1)
	if m.itinerariesFn != nil {
		return m.itinerariesFn(ctx, from, to, departureMs, opts)
	}
	return nil, nil
}

func (m *mockTransitProvider) FindStopsNear(ctx context.Context, lat, lon, maxRadiusMeters float64, limit int, includeNationalRail bool) ([]models.NearbyStopPin, error) {
	if m.nearbyFn != nil {
		return m.nearbyFn(ctx, lat, lon, maxRadiusMeters, limit, includeNationalRail)
	}
	return nil, nil
}

func (m *mockTransitProvider) GetStopArrivals(ctx context.Context, stopID string, opts StopArrivalsOptions) (*models.StopArrivalsResponse, error) {
	if m.arrivalsFn != nil {
		return m.arrivalsFn(ctx, stopID, opts)
	}
	return nil, nil
}

type dynamicParkingProvider struct {
	fn func(bbox models.BoundingBox, maxResults int) models.ParkingsResponse
}

func (d *dynamicParkingProvider) GetParkingsInBounds(bbox models.BoundingBox, maxResults int) models.ParkingsResponse {
	return d.fn(bbox, maxResults)
}

func makeTestOption(id, modeSummary string, durSec float64, transfers int, live bool) models.TripOption {
	now := int64(1_760_000_000_000)
	cost := 2.0
	co2 := 180.0
	hasLive := live
	return models.TripOption{
		ID:                    id,
		ModeSummary:           modeSummary,
		Title:                 "Linea 4",
		Subtitle:              "Fermata A → Fermata B",
		TotalDurationSec:      durSec,
		TotalDistanceMeters:   5000,
		WalkingDistanceMeters: 200,
		Transfers:             transfers,
		DepartureMs:           now,
		ArrivalMs:             now + int64(durSec)*1000,
		EstimatedCostEur:      &cost,
		Co2Grams:              &co2,
		HasLiveData:           &hasLive,
		Tags:                  []string{"live"},
		Legs: []models.TripLeg{
			{
				Mode:           "transit",
				FromName:       "Fermata A",
				ToName:         "Fermata B",
				FromLat:        45.07,
				FromLon:        7.68,
				ToLat:          45.06,
				ToLon:          7.67,
				DistanceMeters: 4800,
				DurationSec:    durSec - 200,
				DepartureMs:    int64Ptr(now + 120_000),
				ArrivalMs:      int64Ptr(now + int64(durSec-80)*1000),
				Shape:          []models.CoordPair{{45.07, 7.68}, {45.06, 7.67}},
			},
		},
	}
}

func TestEstimateParkingSearchSec(t *testing.T) {
	if EstimateParkingSearchSec(4) <= EstimateParkingSearchSec(10) {
		t.Fatalf("expected <=5 spots (%d) > <=10 spots (%d)", EstimateParkingSearchSec(4), EstimateParkingSearchSec(10))
	}
	if EstimateParkingSearchSec(10) != 300 {
		t.Fatalf("expected 300s for 10 free spots, got %d", EstimateParkingSearchSec(10))
	}
	if EstimateParkingSearchSec(10) <= EstimateParkingSearchSec(45) {
		t.Fatalf("expected 10 spots > 45 spots")
	}
	if EstimateParkingSearchSec(45) != 120 {
		t.Fatalf("expected 120s for 45 free spots, got %d", EstimateParkingSearchSec(45))
	}
	if EstimateParkingSearchSec(150) != 45 {
		t.Fatalf("expected 45s for 150 free spots, got %d", EstimateParkingSearchSec(150))
	}
}

func TestEnrichAndRankTripOptions(t *testing.T) {
	riskyFast := makeTestOption("risky-fast", "transit", 1000, 1, true)
	riskyFast.CoincidenceSummary = &models.CoincidenceSummary{
		Status:   "at_risk",
		Headline: "Cambio al limite (1 min)",
		Transfers: []models.TransferSyncInfo{
			{
				FromLine:           "4",
				ToLine:             "REG",
				StopName:           "Porta Nuova",
				ScheduledMarginSec: 120,
				LiveMarginSec:      60,
				WalkSec:            60,
				Status:             "at_risk",
			},
		},
	}

	assuredSafe := makeTestOption("assured-safe", "transit", 1320, 1, true)
	assuredSafe.CoincidenceSummary = &models.CoincidenceSummary{
		Status:   "safe",
		Headline: "Cambio comodo (9 min)",
		Transfers: []models.TransferSyncInfo{
			{
				FromLine:           "15",
				ToLine:             "REG",
				StopName:           "Porta Nuova",
				ScheduledMarginSec: 540,
				LiveMarginSec:      540,
				WalkSec:            60,
				Status:             "safe",
			},
		},
	}

	bikeOpt := makeTestOption("bike-direct", "bike", 900, 0, false)
	walkOpt := makeTestOption("walk-direct", "walk", 2200, 0, false)
	zero := 0.0
	bikeOpt.EstimatedCostEur = &zero
	bikeOpt.Co2Grams = &zero
	walkOpt.EstimatedCostEur = &zero
	walkOpt.Co2Grams = &zero

	enriched, recID := EnrichTripOptions([]models.TripOption{riskyFast, assuredSafe, bikeOpt, walkOpt})
	if recID != "assured-safe" {
		t.Fatalf("expected recommendedOptionId=assured-safe, got %q", recID)
	}

	var safeOut, riskyOut *models.TripOption
	for i := range enriched {
		if enriched[i].ID == "assured-safe" {
			safeOut = &enriched[i]
		}
		if enriched[i].ID == "risky-fast" {
			riskyOut = &enriched[i]
		}
	}
	if safeOut == nil || riskyOut == nil {
		t.Fatalf("missing expected options")
	}
	if safeOut.SafetyLevel != "assured" {
		t.Fatalf("expected assured safetyLevel, got %q", safeOut.SafetyLevel)
	}
	if safeOut.RecommendationLabel != "Consigliato · Sicuro" {
		t.Fatalf("expected 'Consigliato · Sicuro', got %q", safeOut.RecommendationLabel)
	}
	if !containsString(safeOut.Tags, "safest") {
		t.Fatalf("expected safest tag on assured-safe, got %v", safeOut.Tags)
	}
	if riskyOut.SafetyLevel != "at_risk" {
		t.Fatalf("expected at_risk safetyLevel, got %q", riskyOut.SafetyLevel)
	}
	if *safeOut.ReliabilityPct <= *riskyOut.ReliabilityPct {
		t.Fatalf("expected safe reliability (%d) > risky (%d)", *safeOut.ReliabilityPct, *riskyOut.ReliabilityPct)
	}

	bySafest := RankAndFilterTripOptions(enriched, "safest", "all", recID)
	if bySafest[0].ID != "assured-safe" {
		t.Fatalf("expected assured-safe first for sort=safest, got %q", bySafest[0].ID)
	}
	// Bike must still be placed at bottom when mode=all & sort!=greenest
	if bySafest[len(bySafest)-1].ID != "bike-direct" {
		t.Fatalf("expected bike-direct at bottom when mode=all, got %q", bySafest[len(bySafest)-1].ID)
	}

	byFastest := RankAndFilterTripOptions(enriched, "fastest", "all", recID)
	if byFastest[0].ID != "risky-fast" {
		t.Fatalf("expected risky-fast first for sort=fastest, got %q", byFastest[0].ID)
	}

	byGreenest := RankAndFilterTripOptions(enriched, "greenest", "all", recID)
	if byGreenest[0].ID != "bike-direct" {
		t.Fatalf("expected bike-direct first for sort=greenest, got %q", byGreenest[0].ID)
	}

	tabs := ComputeAvailableModes(enriched)
	if len(tabs) != 4 || tabs[0].ID != "all" || tabs[0].Count != 4 {
		t.Fatalf("unexpected mode tabs: %+v", tabs)
	}
}

func TestPlanTripMultimodalLiveParkingCacheAndNoFlight(t *testing.T) {
	allowOSRM := false
	st := store.NewSpatialStore(60_000)

	transit := &mockTransitProvider{
		itinerariesFn: func(_ context.Context, from, to models.TripPlannerPoint, depMs int64, _ TransitQueryOptions) ([]models.TripOption, error) {
			if from.Lat > 45.06 && to.Lat < 45.12 {
				opt := makeTestOption("transit-4", "transit", 1400, 0, true)
				opt.DepartureMs = depMs + 120_000
				opt.ArrivalMs = depMs + 1520_000
				return []models.TripOption{opt}, nil
			}
			return []models.TripOption{}, nil
		},
	}

	fuel := poi.NewFuelPriceService()
	fuel.SeedStations([]models.FuelStationRecord{
		{
			ID:     "fuel-1",
			Brand:  "Eni",
			Name:   "Eni Corso Vittorio",
			City:   "Torino",
			Lat:    45.062,
			Lon:    7.676,
			Prices: []models.FuelPriceEntry{{Fuel: "Benzina", Price: 1.789, IsSelf: true}},
		},
	}, "2026-11-29")

	gbfs := poi.NewGbfsService(poi.WithGbfsSystems([]poi.GbfsSystemConfig{
		{ID: "lime-torino", Operator: "Lime", BrandKey: "lime", City: "Torino", CenterLat: 45.062, CenterLon: 7.678, RadiusKm: 10},
	}))
	bat := 88.0
	gbfs.SeedForTest("lime-torino", []models.MicromobilityRecord{
		{
			ID:         "lime:999",
			SystemID:   "lime-torino",
			Operator:   "Lime",
			BrandKey:   "lime",
			City:       "Torino",
			Category:   "scooter",
			Name:       "Lime #999",
			Lat:        45.0622,
			Lon:        7.6782,
			BatteryPct: &bat,
		},
	})

	var liveSpots *int
	spots8 := 8
	liveSpots = &spots8
	parkings := &dynamicParkingProvider{
		fn: func(_ models.BoundingBox, _ int) models.ParkingsResponse {
			if liveSpots == nil {
				return models.ParkingsResponse{Total: 0, Parkings: []models.ParkingRecord{}}
			}
			return models.ParkingsResponse{
				Total: 1,
				Parkings: []models.ParkingRecord{
					{
						ID:        "pk-live",
						Source:    "torino-5t",
						Name:      "Porta Nuova Garage",
						City:      "Torino",
						Lat:       45.1065,
						Lon:       7.7240,
						FreeSpots: liveSpots,
					},
				},
			}
		},
	}

	svc := NewTripPlannerService(Dependencies{
		Store:           st,
		Transit:         transit,
		Airports:        poi.NewAirportService(nil, st),
		Fuel:            fuel,
		Micromobility:   gbfs,
		Parkings:        parkings,
		AllowRemoteOSRM: &allowOSRM,
	})

	from := models.TripPlannerPoint{Lat: 45.0621, Lon: 7.6781, Name: "Origine"}
	to := models.TripPlannerPoint{Lat: 45.1060, Lon: 7.7235, Name: "Destinazione"}
	dep := int64(1_760_000_000_000)

	planFew := svc.PlanTrip(context.Background(), from, to, PlanTripOptions{DepartureMs: &dep})
	if calls := transit.planCalls.Load(); calls != 1 {
		t.Fatalf("expected 1 transit call, got %d", calls)
	}

	var carDirect, carParkFew, bikeOpt, sharingOpt, walkOpt *models.TripOption
	for i := range planFew.Options {
		o := &planFew.Options[i]
		switch o.ModeSummary {
		case "car":
			carDirect = o
		case "car_park":
			carParkFew = o
		case "bike":
			bikeOpt = o
		case "micromobility":
			sharingOpt = o
		case "walk":
			walkOpt = o
		case "flight":
			t.Fatalf("flight option must never be generated")
		}
	}

	if carDirect == nil || carParkFew == nil || bikeOpt == nil || sharingOpt == nil || walkOpt == nil {
		t.Fatalf("expected transit, car, car_park, bike, micromobility, walk options; got %d options", len(planFew.Options))
	}
	if carDirect.ParkingSearchSec != nil {
		t.Fatalf("car-direct should not have parkingSearchSec")
	}
	if carParkFew.ParkingSearchSec == nil || *carParkFew.ParkingSearchSec != 300 {
		t.Fatalf("expected parkingSearchSec=300 for 8 spots, got %v", carParkFew.ParkingSearchSec)
	}
	// ~6.2 km straight -> ~7.7 km bike @ ~14.5 km/h >= 25 min
	if bikeOpt.TotalDurationSec < 25*60 {
		t.Fatalf("expected realistic bike duration >= 1500s, got %.0fs", bikeOpt.TotalDurationSec)
	}
	// Bike and sharing must be placed at the bottom
	n := len(planFew.Options)
	lastTwo := []string{planFew.Options[n-2].ModeSummary, planFew.Options[n-1].ModeSummary}
	if !((lastTwo[0] == "bike" && lastTwo[1] == "micromobility") || (lastTwo[0] == "micromobility" && lastTwo[1] == "bike")) {
		t.Fatalf("expected bike and micromobility at bottom, got %v", lastTwo)
	}

	// Same parking state + different sort -> must hit planCache (no extra transit call)
	planFast := svc.PlanTrip(context.Background(), from, to, PlanTripOptions{DepartureMs: &dep, Sort: "fastest"})
	if calls := transit.planCalls.Load(); calls != 1 {
		t.Fatalf("expected cache hit (still 1 transit call), got %d", calls)
	}
	if planFast.AppliedSort != "fastest" {
		t.Fatalf("expected AppliedSort=fastest, got %q", planFast.AppliedSort)
	}

	// Change live free spots from 8 -> 85 -> cache must invalidate!
	spots85 := 85
	liveSpots = &spots85
	planMany := svc.PlanTrip(context.Background(), from, to, PlanTripOptions{DepartureMs: &dep})
	if calls := transit.planCalls.Load(); calls != 2 {
		t.Fatalf("expected cache invalidation on live parking change (2 transit calls), got %d", calls)
	}
	var carParkMany *models.TripOption
	for i := range planMany.Options {
		if planMany.Options[i].ModeSummary == "car_park" {
			carParkMany = &planMany.Options[i]
		}
	}
	if carParkMany == nil || *carParkMany.ParkingSearchSec >= *carParkFew.ParkingSearchSec {
		t.Fatalf("expected shorter parkingSearchSec when 85 spots free, got %v", carParkMany)
	}

	// Remove live parking spots -> cache must invalidate and omit car_park
	liveSpots = nil
	planNoPark := svc.PlanTrip(context.Background(), from, to, PlanTripOptions{DepartureMs: &dep})
	if calls := transit.planCalls.Load(); calls != 3 {
		t.Fatalf("expected cache invalidation when live parking disappears, got %d", calls)
	}
	for _, o := range planNoPark.Options {
		if o.ModeSummary == "car_park" {
			t.Fatalf("expected car_park to be omitted when no live parking spots exist")
		}
	}

	// Same point (< 35m) returns early warning with zero options
	samePoint := svc.PlanTrip(context.Background(), from, from, PlanTripOptions{})
	if len(samePoint.Options) != 0 || len(samePoint.Warnings) == 0 {
		t.Fatalf("expected empty options and warning for <35m trip, got %+v", samePoint)
	}

	// Long distance (>400km): no flight option + warning when transit returns empty
	longPlan := svc.PlanTrip(
		context.Background(),
		models.TripPlannerPoint{Lat: 44.8485, Lon: 7.7174, Name: "Carmagnola"},
		models.TripPlannerPoint{Lat: 41.9009, Lon: 12.5020, Name: "Roma Termini"},
		PlanTripOptions{DepartureMs: &dep},
	)
	for _, o := range longPlan.Options {
		if o.ModeSummary == "flight" {
			t.Fatalf("flight option must never be returned")
		}
	}
	if len(longPlan.Warnings) == 0 {
		t.Fatalf("expected warning when transit returns empty list")
	}
}

func TestPlanTripOSRMHTTPAndPaceClamping(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		resp := map[string]any{
			"routes": []map[string]any{
				{
					"distance": 4030.0,
					"duration": 100.0, // unrealistically fast car duration -> must be clamped for bike/foot
					"geometry": map[string]any{
						"coordinates": [][]float64{
							{7.6781, 45.0621},
							{7.6820, 45.0660},
							{7.6870, 45.0708},
						},
					},
					"legs": []map[string]any{
						{
							"steps": []map[string]any{
								{
									"name":     "Via Roma",
									"distance": 500.0,
									"duration": 40.0,
									"maneuver": map[string]any{"type": "depart", "modifier": ""},
								},
								{
									"name":     "Piazza Castello",
									"distance": 0.0,
									"duration": 0.0,
									"maneuver": map[string]any{"type": "arrive", "modifier": ""},
								},
							},
						},
					},
				},
			},
		}
		_ = json.NewEncoder(w).Encode(resp)
	}))
	defer ts.Close()

	allowOSRM := true
	svc := NewTripPlannerService(Dependencies{
		AllowRemoteOSRM: &allowOSRM,
		OSRMURLs: &OSRMBaseURLs{
			Driving: ts.URL + "/drive",
			Cycling: ts.URL + "/bike",
			Foot:    ts.URL + "/foot",
		},
		HTTPClient: &http.Client{Timeout: 2 * time.Second},
	})

	plan := svc.PlanTrip(
		context.Background(),
		models.TripPlannerPoint{Lat: 45.0621, Lon: 7.6781},
		models.TripPlannerPoint{Lat: 45.0708, Lon: 7.6870},
		PlanTripOptions{},
	)

	var bikeOpt, walkOpt, carOpt *models.TripOption
	for i := range plan.Options {
		switch plan.Options[i].ModeSummary {
		case "bike":
			bikeOpt = &plan.Options[i]
		case "walk":
			walkOpt = &plan.Options[i]
		case "car":
			carOpt = &plan.Options[i]
		}
	}
	if bikeOpt == nil || walkOpt == nil || carOpt == nil {
		t.Fatalf("expected car, bike, walk options")
	}
	// 4030m / 4.03 + 60 = 1060s
	if bikeOpt.TotalDurationSec != 1060 {
		t.Fatalf("expected clamped bike duration 1060s, got %.0f", bikeOpt.TotalDurationSec)
	}
	// 4030m / 1.32 = 3053s
	if walkOpt.TotalDurationSec != 3053 {
		t.Fatalf("expected clamped walk duration 3053s, got %.0f", walkOpt.TotalDurationSec)
	}
	if len(carOpt.Legs[0].Shape) != 3 || carOpt.Legs[0].Shape[0] != (models.CoordPair{45.0621, 7.6781}) {
		t.Fatalf("expected flipped [lat, lon] coordinates from OSRM GeoJSON, got %v", carOpt.Legs[0].Shape)
	}
	if len(carOpt.Legs[0].Steps) != 2 || carOpt.Legs[0].Steps[0].Instruction != "Parti su Via Roma" {
		t.Fatalf("unexpected translated OSRM steps: %+v", carOpt.Legs[0].Steps)
	}
}

func TestGetNearbyHub(t *testing.T) {
	st := store.NewSpatialStore(60_000)
	isPassedFalse := false
	isPassedTrue := true
	transit := &mockTransitProvider{
		nearbyFn: func(_ context.Context, lat, lon, _ float64, _ int, _ bool) ([]models.NearbyStopPin, error) {
			return []models.NearbyStopPin{
				{
					MapStopPin: models.MapStopPin{
						StopID:      "S1",
						StopName:    "PORTA NUOVA",
						FeedID:      "torino-gtt",
						VehicleType: models.VehicleTram,
						Lat:         45.0622,
						Lon:         7.6782,
					},
					DistanceMeters: 50,
				},
			}, nil
		},
		arrivalsFn: func(_ context.Context, stopID string, _ StopArrivalsOptions) (*models.StopArrivalsResponse, error) {
			return &models.StopArrivalsResponse{
				StopID:   stopID,
				StopName: "PORTA NUOVA",
				Arrivals: []models.StopArrivalInfo{
					{Line: "4", IsPassed: &isPassedTrue},
					{Line: "9", IsPassed: &isPassedFalse},
					{Line: "15", IsPassed: &isPassedFalse},
				},
			}, nil
		},
	}

	fuel := poi.NewFuelPriceService()
	fuel.SeedStations([]models.FuelStationRecord{
		{
			ID:     "f1",
			Name:   "Eni Self",
			Lat:    45.062,
			Lon:    7.676,
			Prices: []models.FuelPriceEntry{{Fuel: "Benzina", Price: 1.789, IsSelf: true}},
		},
	}, "2026-11-29")

	parkings := poi.NewParkingService()
	free := 42
	parkings.SetParkingsForTest([]models.ParkingRecord{
		{ID: "pk1", Name: "Roma", Lat: 45.0695, Lon: 7.6845, FreeSpots: &free},
	})

	gbfs := poi.NewGbfsService(poi.WithGbfsSystems([]poi.GbfsSystemConfig{
		{ID: "lime-torino", Operator: "Lime", BrandKey: "lime", City: "Torino", CenterLat: 45.062, CenterLon: 7.678, RadiusKm: 10},
	}))
	gbfs.SeedForTest("lime-torino", []models.MicromobilityRecord{
		{ID: "lime:1", Operator: "Lime", Category: "scooter", Lat: 45.0623, Lon: 7.6783},
	})

	svc := NewTripPlannerService(Dependencies{
		Store:         st,
		Transit:       transit,
		Airports:      poi.NewAirportService(nil, st),
		Fuel:          fuel,
		Micromobility: gbfs,
		Parkings:      parkings,
	})

	hub := svc.GetNearbyHub(context.Background(), 45.062, 7.678, 1200)
	if len(hub.Stops) != 1 || len(hub.Stops[0].NextArrivals) != 2 {
		t.Fatalf("expected 1 stop with 2 non-passed arrivals, got %+v", hub.Stops)
	}
	if hub.CheapestFuel == nil || hub.CheapestFuel.BestPrice != 1.789 {
		t.Fatalf("expected cheapestFuel 1.789, got %+v", hub.CheapestFuel)
	}
	if hub.BestParking == nil || *hub.BestParking.Parking.FreeSpots != 42 {
		t.Fatalf("expected bestParking with 42 spots, got %+v", hub.BestParking)
	}
	if hub.NearestSharing == nil || hub.NearestSharing.Item.Operator != "Lime" {
		t.Fatalf("expected nearestSharing Lime, got %+v", hub.NearestSharing)
	}
	if hub.NearestAirport == nil || hub.NearestAirport.Airport.IATA != "TRN" {
		t.Fatalf("expected nearestAirport TRN, got %+v", hub.NearestAirport)
	}
}
