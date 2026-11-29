package route

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	gtfspb "github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"google.golang.org/protobuf/proto"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/gtfs"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/store"
	"livetracking-backend/internal/workers"
)

// Compile-time interface assertions required by workers and poi packages.
var (
	_ workers.ScheduleSynthesizer = (*Service)(nil)
	_ poi.OptionalTransitSearcher = (*Service)(nil)
)

func boolRef(v bool) *bool        { return &v }
func floatRef(v float64) *float64 { return &v }
func intRef(v int) *int           { return &v }
func int64Ref(v int64) *int64     { return &v }
func strRef(v string) *string     { return &v }

func buildTestZipBytes(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("zip create %s: %v", name, err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatalf("zip write %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("zip close: %v", err)
	}
	return buf.Bytes()
}

func testFeedConfig(id string, vType models.VehicleType, bbox *models.BoundingBox, staticURL, rtURL string) *config.TransitFeedConfig {
	return &config.TransitFeedConfig{
		ID:             id,
		Operator:       id,
		City:           "Torino",
		Country:        "IT",
		ProviderType:   "gtfs-rt",
		DefaultType:    vType,
		CoverageBBox:   bbox,
		StaticGTFSURL:  staticURL,
		TripUpdatesURL: rtURL,
	}
}

// futureClockWindow returns today's HH:MM:SS +00:00 in Europe/Rome anchored safely away from midnight
// plus an explicit nowMs so static/RT tests remain deterministic regardless of wall clock.
func deterministicRomeWindow(hour, min int) (nowMs int64, serviceDate string, secBase int) {
	loc, err := time.LoadLocation("Europe/Rome")
	if err != nil {
		loc = time.FixedZone("CET", 3600)
	}
	t := time.Date(2026, 6, 10, hour, min, 0, 0, loc) // Wednesday
	return t.UnixMilli(), t.Format("20060102"), hour*3600 + min*60
}

func formatClockSec(sec int) string {
	h := sec / 3600
	m := (sec % 3600) / 60
	s := sec % 60
	return fmt.Sprintf("%02d:%02d:%02d", h, m, s)
}

func TestServiceInterfacesAndLifecycle(t *testing.T) {
	st := store.NewSpatialStore(120_000)
	feed := testFeedConfig("custom-feed", models.VehicleBus, &models.BoundingBox{
		MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8,
	}, "", "")

	svc := NewService(st, []*config.TransitFeedConfig{feed}, ServiceOptions{
		MaxStaticFeeds:       2,
		AllowViaggiatreno:    boolRef(false),
		AllowNetworkGeometry: boolRef(false),
		DiskCacheEnabled:     boolRef(false),
	})

	svc.RegisterStopTypeOverrides("custom-feed", map[string]models.VehicleType{
		"S_METRO": models.VehicleMetro,
	})

	// Seed workers.CompactGtfsIndex via ScheduleSynthesizer interface.
	wIdx := &workers.CompactGtfsIndex{
		AgencyTimezone: "Europe/Rome",
		Routes: map[string]workers.GtfsRouteMeta{
			"R1": {ShortName: "13", LongName: "Linea 13", RouteType: intRef(3)},
		},
		Stops: map[string]workers.GtfsStopMeta{
			"S_METRO": {Name: "Porta Susa Metro", Code: "PM1", Lat: 45.072, Lon: 7.665},
			"S_BUS":   {Name: "Piazza Castello", Code: "PC1", Lat: 45.071, Lon: 7.686},
		},
		Trips: map[string]workers.GtfsTripMeta{
			"T1": {RouteID: "R1", Headsign: "Campidoglio", ServiceID: "SVC1"},
		},
		RouteFallbackTrips: map[string]workers.GtfsTripMeta{
			"R1": {RouteID: "R1", Headsign: "Campidoglio", ServiceID: "SVC1"},
		},
		Calendar: map[string]workers.GtfsCalendarEntry{
			"SVC1": {Days: [7]bool{true, true, true, true, true, true, true}, StartDate: "20200101", EndDate: "20301231"},
		},
	}
	svc.SeedStaticIndex("custom-feed", wIdx)

	sizes := svc.GetCacheSizes()
	if sizes["staticFeeds"] != 1 {
		t.Fatalf("expected 1 static index in cache, got %v", sizes)
	}

	// Verify stop override promoted S_METRO into MetroStopIDs and respected by GetStopsInBounds.
	res, err := svc.GetStopsInBoundsDetailed(context.Background(), models.BoundingBox{
		MinLat: 45.05, MaxLat: 45.09, MinLon: 7.64, MaxLon: 7.70,
	}, 20, false)
	if err != nil {
		t.Fatalf("GetStopsInBoundsDetailed error: %v", err)
	}
	var foundMetro bool
	for _, pin := range res.Stops {
		if pin.StopID == "S_METRO" && pin.VehicleType == models.VehicleMetro {
			foundMetro = true
		}
	}
	if !foundMetro {
		t.Fatalf("expected S_METRO to carry VehicleMetro override, got %+v", res.Stops)
	}

	// Verify GetStopsInBounds convenience wrapper + WarmFeedsForBBox.
	plainPins, err := svc.GetStopsInBounds(context.Background(), models.BoundingBox{
		MinLat: 45.05, MaxLat: 45.09, MinLon: 7.64, MaxLon: 7.70,
	}, 20, false)
	if err != nil || len(plainPins) != len(res.Stops) {
		t.Fatalf("expected GetStopsInBounds len=%d, got len=%d err=%v", len(res.Stops), len(plainPins), err)
	}
	svc.WarmFeedsForBBox(models.BoundingBox{MinLat: 45.05, MaxLat: 45.09, MinLon: 7.64, MaxLon: 7.70})

	// Register custom LiveRouteProvider via ScheduleSynthesizer and verify GetVehicleRoute calls it.
	svc.RegisterLiveRouteProvider("live-src", func(v models.VehicleRecord, trail []models.CoordPair) *models.VehicleRouteDetails {
		return &models.VehicleRouteDetails{
			VehicleID:   v.ID,
			Destination: "Custom Dest",
			Source:      "live-src",
			AllStops: []models.RouteStopInfo{
				{ID: "CS1", Name: "Custom Stop", Lat: 45.07, Lon: 7.68, IsNext: boolRef(true)},
			},
			Shape: []models.CoordPair{{45.07, 7.68}, {45.08, 7.69}},
		}
	})
	svc.RegisterScheduledStopProvider("sched-stop", func(stopID, feedID string, nowMs int64) []models.StopArrivalInfo { return nil })
	svc.RegisterScheduledTripProvider("sched-trip", func(tripID string) []workers.ScheduledTripStopTime { return nil })

	st.Upsert(models.VehicleRecord{
		ID:        "live-src:veh-42",
		Type:      models.VehicleTrain,
		Callsign:  "IC 501",
		Lat:       45.07,
		Lon:       7.68,
		UpdatedAt: time.Now().UnixMilli(),
		Meta:      &models.VehicleMeta{Operator: "live-src"},
	})
	det, err := svc.GetVehicleRoute(context.Background(), "live-src:veh-42")
	if err != nil || det == nil {
		t.Fatalf("expected custom LiveRouteProvider result, got det=%v err=%v", det, err)
	}
	if det.Destination != "Custom Dest" || det.Source != "live-src" || len(det.AllStops) != 1 {
		t.Fatalf("unexpected custom route details: %+v", det)
	}

	// LRU eviction test with MaxStaticFeeds=2.
	svc.RegisterFeeds([]*config.TransitFeedConfig{
		testFeedConfig("extra-1", models.VehicleBus, nil, "", ""),
		testFeedConfig("extra-2", models.VehicleBus, nil, "", ""),
	})
	svc.SeedGtfsStaticIndex("extra-1", &gtfs.CompactGtfsIndex{AgencyTimezone: "UTC"})
	svc.SeedGtfsStaticIndex("extra-2", &gtfs.CompactGtfsIndex{AgencyTimezone: "UTC"})
	if svc.GetCacheSizes()["staticFeeds"] != 2 {
		t.Fatalf("expected bounded static cache size 2, got %v", svc.GetCacheSizes())
	}

	svc.StartBackgroundCacheRefresh()
	svc.StopBackgroundCacheRefresh()
}

func TestViaggiatrenoService(t *testing.T) {
	if got := NormalizeStationKey("Turin Porta Nuova"); got != "torino porta nuova" {
		t.Fatalf("expected exonym 'torino porta nuova', got %q", got)
	}

	var autocompleteHits atomic.Int32
	var boardHits atomic.Int32
	var trainHits atomic.Int32
	var failMode atomic.Bool

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if failMode.Load() {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		p := r.URL.Path
		switch {
		case strings.Contains(p, "/cercaStazione/"):
			autocompleteHits.Add(1)
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "S00219", "nomeLungo": "TORINO PORTA NUOVA", "nomeBreve": "Torino P.N."},
				{"id": "S00221", "nomeLungo": "TORINO LINGOTTO", "nomeBreve": "Torino Ling."},
			})
		case strings.Contains(p, "/partenze/S00219/"):
			boardHits.Add(1)
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"numeroTreno":        2015,
					"categoria":          "RV",
					"destinazione":       "MILANO CENTRALE",
					"binarioEffettivo":   "5",
					"binarioProgrammato": "4",
					"ritardo":            7,
					"orarioPartenza":     1781089200000,
					"codOrigine":         "S00219",
				},
				{
					"numeroTreno":   2017,
					"categoria":     "REG",
					"destinazione":  "GENOVA BRIGNOLE",
					"cancellato":    true,
					"provvedimento": 1,
				},
			})
		case strings.Contains(p, "/arrivi/S00219/"):
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"numeroTreno":      2020,
					"categoria":        "FR",
					"origine":          "ROMA TERMINI",
					"binarioEffettivo": "2 EST",
					"ritardo":          -2,
					"orarioArrivo":     1781091000000,
					"codOrigine":       "S08409",
				},
			})
		case strings.Contains(p, "/cercaNumeroTrenoTrenoAutocomplete/2015"):
			_, _ = w.Write([]byte("2015 - TORINO PORTA NUOVA|2015-S00219-1781085600000\n"))
		case strings.Contains(p, "/andamentoTreno/S00219/2015/"):
			trainHits.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"origine":         "TORINO PORTA NUOVA",
				"destinazione":    "MILANO CENTRALE",
				"compNumeroTreno": "RV 2015",
				"ritardo":         7,
				"arrivato":        false,
				"nonPartito":      false,
				"cancellato":      false,
				"fermate": []map[string]any{
					{
						"stazione":           "TORINO PORTA NUOVA",
						"id":                 "S00219",
						"programmata":        1781089200000,
						"effettiva":          1781089620000,
						"binarioEffettivo":   "5",
						"binarioProgrammato": "4",
						"tipoFermata":        "P",
					},
					{
						"stazione":           "CHIVASSO",
						"id":                 "S00230",
						"programmata":        1781090400000,
						"binarioProgrammato": "2",
						"tipoFermata":        "F",
						"fermataSuccessiva":  true,
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	vt := NewViaggiatrenoService(
		WithViaggiatrenoBaseURL(srv.URL),
		WithViaggiatrenoHTTPClient(srv.Client()),
	)

	ctx := context.Background()
	stID, ok := vt.ResolveStationID(ctx, "Turin Porta Nuova")
	if !ok || stID != "S00219" {
		t.Fatalf("expected S00219, got %q (ok=%v)", stID, ok)
	}
	// Second lookup must use 24h station cache.
	if stID2, ok2 := vt.ResolveStationID(ctx, "Torino Porta Nuova"); !ok2 || stID2 != "S00219" {
		t.Fatalf("expected cached S00219, got %q", stID2)
	}
	if autocompleteHits.Load() != 1 {
		t.Fatalf("expected exactly 1 autocomplete HTTP call, got %d", autocompleteHits.Load())
	}

	hints := vt.GetStationTrainHints(ctx, "Torino Porta Nuova")
	if len(hints) < 3 {
		t.Fatalf("expected 3 train hints (departures + arrivals), got %+v", hints)
	}
	if h := hints["2015"]; h.Platform != "Bin. 5" || !h.IsPlatformConfirmed || h.DelayMin == nil || *h.DelayMin != 7 {
		t.Fatalf("unexpected departure hint for 2015: %+v", h)
	}
	if h := hints["2017"]; !h.Cancelled {
		t.Fatalf("expected train 2017 cancelled, got %+v", h)
	}
	if h := hints["2020"]; h.Platform != "Bin. 2 EST" || h.DelayMin == nil || *h.DelayMin != -2 {
		t.Fatalf("unexpected arrival hint for 2020: %+v", h)
	}
	_ = vt.GetStationTrainHints(ctx, "Torino Porta Nuova")
	if boardHits.Load() != 1 {
		t.Fatalf("expected cached board on 2nd call, got %d HTTP hits", boardHits.Load())
	}

	status := vt.GetTrainStatusByNumber(ctx, "2015", "S00219")
	if status == nil || status.Origin != "TORINO PORTA NUOVA" || status.Destination != "MILANO CENTRALE" || len(status.Stops) != 2 {
		t.Fatalf("unexpected train status: %+v", status)
	}
	if status.Stops[1].Platform != "Bin. 2" || status.DelaySec == nil || *status.DelaySec != 420 {
		t.Fatalf("expected CHIVASSO Platform='Bin. 2' & DelaySec=420, got stop=%+v status=%+v", status.Stops[1], status)
	}
	_ = vt.GetTrainStatusByNumber(ctx, "2015", "S00219")
	if trainHits.Load() != 1 {
		t.Fatalf("expected cached train status on 2nd call, got %d HTTP hits", trainHits.Load())
	}

	// Verify cooldown triggers on error without hitting server repeatedly.
	failMode.Store(true)
	if got := vt.GetStationTrainHints(ctx, "Milano Centrale"); len(got) != 0 {
		t.Fatalf("expected empty hints on error, got %+v", got)
	}
	hitsAfterFail := autocompleteHits.Load()
	_ = vt.GetStationTrainHints(ctx, "Roma Termini")
	if autocompleteHits.Load() != hitsAfterFail {
		t.Fatalf("expected cooldown to suppress follow-up HTTP request")
	}
}

func TestRouteGeometryService(t *testing.T) {
	var roadCalls, railCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/road/route/v1/driving/"):
			roadCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": "Ok",
				"routes": []map[string]any{
					{
						"geometry": map[string]any{
							"coordinates": [][]float64{
								{7.680, 45.070},
								{7.685, 45.072},
								{7.690, 45.074},
							},
						},
					},
				},
			})
		case strings.HasPrefix(r.URL.Path, "/rail/osm/eu/route/v1/train/"):
			n := railCalls.Add(1)
			// Return error on first call with 3+ coords to verify segmented fallback, then succeed per pair.
			if n == 1 && strings.Count(r.URL.Path, ";") >= 2 {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"code": "Ok",
				"routes": []map[string]any{
					{
						"geometry": map[string]any{
							"coordinates": [][]float64{
								{7.670, 45.060},
								{7.680, 45.070},
							},
						},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	rg := NewRouteGeometryService(
		WithGeometryBaseURLs(srv.URL+"/road", srv.URL+"/rail"),
		WithGeometryHTTPClient(srv.Client()),
	)

	busStops := []models.CoordPair{{45.070, 7.680}, {45.074, 7.690}}
	snappedRoad := rg.SnapStopsToNetwork(context.Background(), "bus:13", models.VehicleBus, busStops, SnapOptions{})
	if len(snappedRoad) != 3 || roadCalls.Load() != 1 {
		t.Fatalf("expected 3 road coords & 1 HTTP call, got len=%d calls=%d", len(snappedRoad), roadCalls.Load())
	}
	if cached, ok := rg.GetCachedShape("bus:13"); !ok || len(cached) != 3 {
		t.Fatalf("expected cached shape for bus:13, got ok=%v len=%d", ok, len(cached))
	}
	// Repeat call hits 6h cache.
	_ = rg.SnapStopsToNetwork(context.Background(), "bus:13", models.VehicleBus, busStops, SnapOptions{})
	if roadCalls.Load() != 1 {
		t.Fatalf("expected cache hit on 2nd road snap, got %d calls", roadCalls.Load())
	}

	// Rail segmented fallback when full OSRM batch fails.
	railStops := []models.CoordPair{{45.060, 7.670}, {45.070, 7.680}, {45.080, 7.690}}
	snappedRail := rg.SnapStopsToNetwork(context.Background(), "rail:rv1", models.VehicleTrain, railStops, SnapOptions{})
	if len(snappedRail) < 2 || railCalls.Load() < 2 {
		t.Fatalf("expected rail fallback to succeed, got len=%d calls=%d", len(snappedRail), railCalls.Load())
	}

	// Polyline helpers & RDP decimation.
	collinear := []models.CoordPair{{45.00, 7.00}, {45.01, 7.01}, {45.02, 7.02}, {45.05, 7.00}}
	if simp := RDPSimplify(collinear, 0.0005); len(simp) != 3 {
		t.Fatalf("expected RDP to drop collinear interior vertex (len=3), got len=%d: %+v", len(simp), simp)
	}
	if dec := DecimatePolyline(make([]models.CoordPair, 50), 10); len(dec) > 10 {
		t.Fatalf("expected decimated length <= 10, got %d", len(dec))
	}
	if !HasCoarseShapeSegments([]models.CoordPair{{45.0, 7.0}, {45.1, 7.1}}, 900) {
		t.Fatalf("expected coarse segment detection for >10km span")
	}
	sliced := SliceShapeBetweenCoords([]models.CoordPair{
		{45.00, 7.60}, {45.01, 7.61}, {45.02, 7.62}, {45.03, 7.63},
	}, 45.01, 7.61, 45.03, 7.63)
	if len(sliced) != 3 || sliced[0][0] != 45.01 || sliced[2][0] != 45.03 {
		t.Fatalf("unexpected sliced shape: %+v", sliced)
	}
	if lbl := BearingToItalianLabel(92); lbl != "→ Dir. Est" {
		t.Fatalf("expected '→ Dir. Est' for 92 deg, got %q", lbl)
	}
	if proj := ProjectPoint(45.0, 7.6, 0, 1000); proj[0] <= 45.008 {
		t.Fatalf("expected ~1km northward projection, got %+v", proj)
	}
}

func TestGetStopsInBoundsDetailed_WorldGridPartialAndTruncated(t *testing.T) {
	// 1) World-coordinate grid bucketing (`0.002..0.064` deg), rail/metro priority reservation, & Truncated flag.
	urbanBBox := &models.BoundingBox{MinLat: 45.00, MaxLat: 45.12, MinLon: 7.60, MaxLon: 7.75}
	svc := NewService(nil, []*config.TransitFeedConfig{
		testFeedConfig("gtt-bus", models.VehicleBus, urbanBBox, "", ""),
		testFeedConfig("italia-trenitalia", models.VehicleTrain, urbanBBox, "", ""),
	}, ServiceOptions{AllowViaggiatreno: boolRef(false), DiskCacheEnabled: boolRef(false)})

	busStops := make(map[string]gtfs.GtfsStopMeta)
	for i := 0; i < 40; i++ {
		lat := 45.020 + float64(i%8)*0.007
		lon := 7.620 + float64(i/8)*0.011
		busStops[fmt.Sprintf("B%02d", i)] = gtfs.GtfsStopMeta{
			Name: fmt.Sprintf("Fermata %02d", i),
			Code: fmt.Sprintf("10%02d", i),
			Lat:  lat,
			Lon:  lon,
		}
	}
	svc.SeedGtfsStaticIndex("gtt-bus", &gtfs.CompactGtfsIndex{
		CreatedAt: time.Now().UnixMilli(),
		Stops:     busStops,
	})

	trainStops := map[string]gtfs.GtfsStopMeta{
		"S00219":   {Name: "Torino Porta Nuova", Code: "TPN", Lat: 45.0620, Lon: 7.6780},
		"S00219_2": {Name: "Torino Porta Nuova", Code: "TPN2", Lat: 45.0622, Lon: 7.6782}, // <=350m dup -> merged!
		"S00221":   {Name: "Torino Porta Susa", Code: "TPS", Lat: 45.0725, Lon: 7.6650},
	}
	svc.SeedGtfsStaticIndex("italia-trenitalia", &gtfs.CompactGtfsIndex{
		CreatedAt: time.Now().UnixMilli(),
		Stops:     trainStops,
	})

	queryBBox := models.BoundingBox{MinLat: 45.01, MaxLat: 45.09, MinLon: 7.61, MaxLon: 7.72}
	res1, err := svc.GetStopsInBoundsDetailed(context.Background(), queryBBox, 12, false)
	if err != nil {
		t.Fatalf("GetStopsInBoundsDetailed error: %v", err)
	}
	if !res1.Truncated || len(res1.Stops) != 12 || res1.Partial {
		t.Fatalf("expected truncated=true, len=12, partial=false; got truncated=%v len=%d partial=%v", res1.Truncated, len(res1.Stops), res1.Partial)
	}

	trainCount := 0
	for _, st := range res1.Stops {
		if st.VehicleType == models.VehicleTrain {
			trainCount++
		}
	}
	if trainCount != 2 {
		t.Fatalf("expected 2 deduplicated rail stations reserved before surface stops, got %d", trainCount)
	}

	// Verify deterministic world-grid stability on a slightly shifted bbox covering same grid cells.
	shiftedBBox := models.BoundingBox{MinLat: 45.011, MaxLat: 45.091, MinLon: 7.611, MaxLon: 7.721}
	res2, err := svc.GetStopsInBoundsDetailed(context.Background(), shiftedBBox, 12, false)
	if err != nil {
		t.Fatalf("shifted GetStopsInBoundsDetailed error: %v", err)
	}
	if len(res2.Stops) != 12 {
		t.Fatalf("expected 12 stops on shifted bbox, got %d", len(res2.Stops))
	}
	matches := 0
	seen1 := make(map[string]struct{})
	for _, s1 := range res1.Stops {
		seen1[s1.StopID] = struct{}{}
	}
	for _, s2 := range res2.Stops {
		if _, ok := seen1[s2.StopID]; ok {
			matches++
		}
	}
	if matches < 10 {
		t.Fatalf("expected high grid stability across tiny pan (>=10/12 identical pins), got %d/12", matches)
	}

	// onlyTrainStations filter must return only VehicleTrain pins.
	onlyRail, err := svc.GetStopsInBoundsDetailed(context.Background(), queryBBox, 20, true)
	if err != nil || len(onlyRail.Stops) != 2 {
		t.Fatalf("expected 2 rail-only stations, got len=%d err=%v", len(onlyRail.Stops), err)
	}

	// 2) Cold feed timeout (>1500ms) sets Partial:true and skips bbox cache; once warm, Partial:false & cached!
	zipBytes := buildTestZipBytes(t, map[string]string{
		"agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nA,SlowCo,https://example.com,Europe/Rome\n",
		"stops.txt":  "stop_id,stop_code,stop_name,stop_lat,stop_lon\nSLOW1,SL1,Stazione Lenta,45.0710,7.6850\n",
		"routes.txt": "route_id,route_short_name,route_long_name,route_type\nRL,1,Linea 1,3\n",
		"trips.txt":  "route_id,service_id,trip_id,trip_headsign\nRL,S1,TL1,Centro\n",
	})
	var slowServeDone sync.WaitGroup
	slowServeDone.Add(1)
	var servedOnce atomic.Bool
	slowZipSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !servedOnce.Swap(true) {
			defer slowServeDone.Done()
			time.Sleep(1800 * time.Millisecond) // > 1500ms race timeout in GetStopsInBoundsDetailed
		}
		w.Header().Set("Content-Type", "application/zip")
		_, _ = w.Write(zipBytes)
	}))
	defer slowZipSrv.Close()

	slowBBox := &models.BoundingBox{MinLat: 45.05, MaxLat: 45.09, MinLon: 7.66, MaxLon: 7.71}
	slowFeed := testFeedConfig("slow-cold-feed", models.VehicleBus, slowBBox, slowZipSrv.URL+"/gtfs.zip", "")
	zl := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{DisableDiskCache: true, HTTPClient: slowZipSrv.Client()})
	svcPartial := NewService(nil, []*config.TransitFeedConfig{
		slowFeed,
		testFeedConfig("fast-seeded", models.VehicleBus, slowBBox, "", ""),
	}, ServiceOptions{
		ZipLoader:         zl,
		HTTPClient:        slowZipSrv.Client(),
		AllowViaggiatreno: boolRef(false),
		DiskCacheEnabled:  boolRef(false),
	})
	svcPartial.SeedGtfsStaticIndex("fast-seeded", &gtfs.CompactGtfsIndex{
		CreatedAt: time.Now().UnixMilli(),
		Stops: map[string]gtfs.GtfsStopMeta{
			"FAST1": {Name: "Fermata Veloce", Lat: 45.0705, Lon: 7.6840},
		},
	})

	partialRes, err := svcPartial.GetStopsInBoundsDetailed(context.Background(), *slowBBox, 50, false)
	if err != nil {
		t.Fatalf("GetStopsInBoundsDetailed cold feed error: %v", err)
	}
	if !partialRes.Partial {
		t.Fatalf("expected Partial=true when slow-cold-feed exceeded 1500ms")
	}
	if len(partialRes.Stops) != 1 || partialRes.Stops[0].StopID != "FAST1" {
		t.Fatalf("expected fast-seeded stop returned even when slow feed timed out, got %+v", partialRes.Stops)
	}
	if svcPartial.GetCacheSizes()["stopsBBox"] != 0 {
		t.Fatalf("expected partial response NOT cached in stopsBBoxCache, got sizes=%v", svcPartial.GetCacheSizes())
	}

	// Wait for background slow-cold-feed download to complete and populate staticCache.
	slowServeDone.Wait()
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if svcPartial.staticCache.Has("slow-cold-feed") {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}

	warmRes, err := svcPartial.GetStopsInBoundsDetailed(context.Background(), *slowBBox, 50, false)
	if err != nil {
		t.Fatalf("warm GetStopsInBoundsDetailed error: %v", err)
	}
	if warmRes.Partial || len(warmRes.Stops) != 2 {
		t.Fatalf("expected Partial=false and both FAST1+SLOW1 after warming, got partial=%v stops=%+v", warmRes.Partial, warmRes.Stops)
	}
	if svcPartial.GetCacheSizes()["stopsBBox"] == 0 {
		t.Fatalf("expected complete response cached in stopsBBoxCache")
	}
}

func TestPrewarmViewport_OpensSQLiteFetchesTripUpdatesAndIndexesStopTimes(t *testing.T) {
	_, svcDate, secBase := deterministicRomeWindow(12, 0)
	zipBytes := buildTestZipBytes(t, map[string]string{
		"agency.txt":     "agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,https://gtt.to.it,Europe/Rome\n",
		"stops.txt":      "stop_id,stop_code,stop_name,stop_lat,stop_lon\nST1,101,Piazza Castello,45.0703,7.6869\nST2,102,Porta Nuova,45.0620,7.6780\n",
		"routes.txt":     "route_id,route_short_name,route_long_name,route_type\nR15,15,Tram 15,0\n",
		"calendar.txt":   "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nSVC1,1,1,1,1,1,1,1,20200101,20301231\n",
		"trips.txt":      "route_id,service_id,trip_id,trip_headsign,direction_id\nR15,SVC1,TRIP15,Sassi,0\n",
		"stop_times.txt": fmt.Sprintf("trip_id,arrival_time,departure_time,stop_id,stop_sequence\nTRIP15,%s,%s,ST1,1\nTRIP15,%s,%s,ST2,2\n", formatClockSec(secBase+120), formatClockSec(secBase+120), formatClockSec(secBase+420), formatClockSec(secBase+420)),
	})

	pbMsg := &gtfspb.FeedMessage{
		Header: &gtfspb.FeedHeader{
			GtfsRealtimeVersion: strRef("2.0"),
			Timestamp:           proto.Uint64(uint64(time.Now().Unix())),
		},
		Entity: []*gtfspb.FeedEntity{
			{
				Id: strRef("tu-1"),
				TripUpdate: &gtfspb.TripUpdate{
					Trip: &gtfspb.TripDescriptor{
						TripId:  strRef("TRIP15"),
						RouteId: strRef("R15"),
					},
					StopTimeUpdate: []*gtfspb.TripUpdate_StopTimeUpdate{
						{
							StopSequence: proto.Uint32(1),
							StopId:       strRef("ST1"),
							Departure:    &gtfspb.TripUpdate_StopTimeEvent{Delay: proto.Int32(90)},
						},
					},
				},
			},
		},
	}
	pbBytes, err := proto.Marshal(pbMsg)
	if err != nil {
		t.Fatalf("marshal TripUpdates pb: %v", err)
	}

	var tuHits atomic.Int32
	var zipHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/tu.pb":
			tuHits.Add(1)
			w.Header().Set("Content-Type", "application/x-protobuf")
			_, _ = w.Write(pbBytes)
		case "/gtfs.zip":
			zipHits.Add(1)
			w.Header().Set("Content-Type", "application/zip")
			_, _ = w.Write(zipBytes)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	cacheDir := t.TempDir()
	zl := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{
		CacheDir:   cacheDir,
		HTTPClient: srv.Client(),
	})
	sqlStore := gtfs.NewSQLiteStore(gtfs.SQLiteStoreOptions{
		CacheDir:  cacheDir,
		Enabled:   boolRef(true),
		ZipLoader: zl,
	})
	t.Cleanup(sqlStore.CloseAll)

	compactIdx := gtfs.BuildCompactGtfsIndex(map[string]string{
		"agency.txt":   "agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,https://gtt.to.it,Europe/Rome\n",
		"stops.txt":    "stop_id,stop_code,stop_name,stop_lat,stop_lon\nST1,101,Piazza Castello,45.0703,7.6869\nST2,102,Porta Nuova,45.0620,7.6780\n",
		"routes.txt":   "route_id,route_short_name,route_long_name,route_type\nR15,15,Tram 15,0\n",
		"calendar.txt": fmt.Sprintf("service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nSVC1,1,1,1,1,1,1,1,%s,20301231\n", svcDate),
		"trips.txt":    "route_id,service_id,trip_id,trip_headsign,direction_id\nR15,SVC1,TRIP15,Sassi,0\n",
	})

	feedID := "prewarm-gtt"
	staticURL := srv.URL + "/gtfs.zip"
	if err := sqlStore.SaveCompactIndex(context.Background(), feedID, staticURL, compactIdx, false); err != nil {
		t.Fatalf("SaveCompactIndex: %v", err)
	}
	// Close DB handle before PrewarmViewport to ensure PrewarmViewport re-opens it in background.
	sqlStore.CloseAll()
	if sqlStore.OpenDBCount() != 0 {
		t.Fatalf("expected OpenDBCount=0 before PrewarmViewport, got %d", sqlStore.OpenDBCount())
	}
	if _, err := sqlStore.GetStopArrivals(feedID, "ST1"); err != gtfs.ErrStopTimesNotReady {
		t.Fatalf("expected ErrStopTimesNotReady before PrewarmViewport, got %v", err)
	}

	feedCfg := testFeedConfig(feedID, models.VehicleTram, &models.BoundingBox{
		MinLat: 45.00, MaxLat: 45.14, MinLon: 7.60, MaxLon: 7.75,
	}, staticURL, srv.URL+"/tu.pb")

	svc := NewService(nil, []*config.TransitFeedConfig{feedCfg}, ServiceOptions{
		SQLiteStore:       sqlStore,
		ZipLoader:         zl,
		HTTPClient:        srv.Client(),
		CacheDir:          cacheDir,
		AllowViaggiatreno: boolRef(false),
	})

	tStart := time.Now()
	svc.PrewarmViewport(45.0703, 7.6869)
	if elapsed := time.Since(tStart); elapsed > 100*time.Millisecond {
		t.Fatalf("PrewarmViewport must return non-blockingly, took %v", elapsed)
	}

	deadline := time.Now().Add(3 * time.Second)
	warmed := false
	for time.Now().Before(deadline) {
		arr, arrErr := sqlStore.GetStopArrivals(feedID, "ST1")
		if tuHits.Load() >= 1 && sqlStore.OpenDBCount() >= 1 && arrErr == nil && len(arr) > 0 {
			warmed = true
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !warmed {
		arr, arrErr := sqlStore.GetStopArrivals(feedID, "ST1")
		t.Fatalf("PrewarmViewport did not finish warming in time: tuHits=%d zipHits=%d openDB=%d arrErr=%v arrLen=%d",
			tuHits.Load(), zipHits.Load(), sqlStore.OpenDBCount(), arrErr, len(arr))
	}

	// Verify SQLite-only FindStopsNear & GetStopArrivals work without loading staticCache into RAM.
	if svc.staticCache.Has(feedID) {
		t.Fatalf("expected staticCache NOT to load RAM index when SQLite DB exists")
	}
	nearSQL, nearErr := svc.FindStopsNear(context.Background(), 45.0703, 7.6869, 2500, 5, false)
	if nearErr != nil || len(nearSQL) < 2 {
		t.Fatalf("expected >=2 stops from SQLite FindStopsNear fallback, got len=%d err=%v", len(nearSQL), nearErr)
	}
	stopResp, stopErr := svc.GetStopArrivals(context.Background(), "ST1", StopArrivalsOptions{FeedID: feedID})
	if stopErr != nil || stopResp == nil || stopResp.StopID != "ST1" {
		t.Fatalf("expected non-nil StopArrivalsResponse from SQLite feed, got resp=%+v err=%v", stopResp, stopErr)
	}
}

func TestSearchStops_And_SearchRoutes(t *testing.T) {
	cacheDir := t.TempDir()
	zl := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{CacheDir: cacheDir, DisableDiskCache: true})
	sqlStore := gtfs.NewSQLiteStore(gtfs.SQLiteStoreOptions{
		CacheDir:  cacheDir,
		Enabled:   boolRef(true),
		ZipLoader: zl,
	})
	t.Cleanup(sqlStore.CloseAll)

	staticURL := "https://example.test/piemonte-search.zip"
	sqlFeed := testFeedConfig("gtt-search", models.VehicleBus, &models.BoundingBox{
		MinLat: 45.00, MaxLat: 45.25, MinLon: 7.50, MaxLon: 7.80,
	}, staticURL, "")
	sqlFeed.City = "Torino"

	idx := gtfs.BuildCompactGtfsIndex(map[string]string{
		"agency.txt": "agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,https://gtt.to.it,Europe/Rome\n",
		"stops.txt": "stop_id,stop_code,stop_name,stop_lat,stop_lon\n" +
			"CIR1,C100,Ciriè Stazione,45.2330,7.6040\n" +
			"PC1,2045,Piazza Castello,45.0710,7.6860\n" +
			"PC2,2046,Piazza Statuto,45.0760,7.6710\n",
		"routes.txt": "route_id,route_short_name,route_long_name,route_type\n" +
			"R13,13,Piazza Campanella - Gran Madre,3\n" +
			"R13N,13N,Linea 13 Notturna,3\n" +
			"R4,4,Falchera - Drosso,0\n",
		"trips.txt": "route_id,service_id,trip_id,trip_headsign\nR13,S1,T13,Gran Madre\nR4,S1,T4,Drosso\n",
	})
	if err := sqlStore.SaveCompactIndex(context.Background(), sqlFeed.ID, staticURL, idx, false); err != nil {
		t.Fatalf("SaveCompactIndex: %v", err)
	}

	// Slow cold HTTP feed to verify 450ms race timeout in SearchStops/SearchRoutes doesn't hang.
	coldStopCh := make(chan struct{})
	coldSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(1200 * time.Millisecond):
		case <-coldStopCh:
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	t.Cleanup(func() {
		close(coldStopCh)
		coldSrv.Close()
	})
	coldFeed := testFeedConfig("cold-slow", models.VehicleBus, &models.BoundingBox{
		MinLat: 45.05, MaxLat: 45.09, MinLon: 7.66, MaxLon: 7.70,
	}, coldSrv.URL+"/slow.zip", "")

	st := store.NewSpatialStore(120_000)
	st.Upsert(models.VehicleRecord{
		ID:        "gtt-search:v13",
		Type:      models.VehicleBus,
		Callsign:  "13",
		Lat:       45.071,
		Lon:       7.686,
		UpdatedAt: time.Now().UnixMilli(),
		Meta:      &models.VehicleMeta{RouteID: "13", RawRouteID: "R13"},
	})

	svc := NewService(st, []*config.TransitFeedConfig{sqlFeed, coldFeed}, ServiceOptions{
		SQLiteStore:       sqlStore,
		ZipLoader:         gtfs.NewZipLoader(gtfs.ZipLoaderOptions{CacheDir: cacheDir, HTTPClient: coldSrv.Client(), DisableDiskCache: true}),
		HTTPClient:        coldSrv.Client(),
		CacheDir:          cacheDir,
		AllowViaggiatreno: boolRef(false),
	})

	ctx := context.Background()
	refLat, refLon := 45.0710, 7.6860

	// 1. Accent-insensitive SQLite FTS5 SearchStops ("cirie" matches "Ciriè Stazione").
	start := time.Now()
	cirieHits, err := svc.SearchStops(ctx, "cirie", &refLat, &refLon, 5)
	if err != nil {
		t.Fatalf("SearchStops(cirie) error: %v", err)
	}
	if time.Since(start) > 1200*time.Millisecond {
		t.Fatalf("expected SearchStops to respect ~450ms cold-feed timeout, took %v", time.Since(start))
	}
	if len(cirieHits) == 0 || cirieHits[0].StopID != "CIR1" {
		t.Fatalf("expected CIR1 first for accent-insensitive 'cirie', got %+v", cirieHits)
	}

	// 2. Italian abbreviation normalization ("p.zza castello" -> "piazza castello").
	piazzaHits, err := svc.SearchStops(ctx, "p.zza castello", &refLat, &refLon, 5)
	if err != nil || len(piazzaHits) == 0 || piazzaHits[0].StopID != "PC1" {
		t.Fatalf("expected PC1 for 'p.zza castello', got hits=%+v err=%v", piazzaHits, err)
	}

	// 3. Exact stop_code match.
	codeHits, err := svc.SearchStops(ctx, "2046", &refLat, &refLon, 5)
	if err != nil || len(codeHits) == 0 || codeHits[0].StopID != "PC2" {
		t.Fatalf("expected PC2 for exact code '2046', got hits=%+v err=%v", codeHits, err)
	}

	// 4. SearchRoutes ranking: exact "13" + city filter "torino 13" beats "13N".
	routeHits, err := svc.SearchRoutes(ctx, "torino 13", &refLat, &refLon, 10)
	if err != nil || len(routeHits) == 0 {
		t.Fatalf("SearchRoutes error: %v, hits: %+v", err, routeHits)
	}
	if routeHits[0].Line != "13" || routeHits[0].LiveCount < 1 {
		t.Fatalf("expected exact line '13' with LiveCount>=1 first, got %+v", routeHits[0])
	}
}

func TestGetStopArrivals_LiveMergedWithStaticAndViaggiatreno(t *testing.T) {
	// Anchor near current local time in Europe/Rome because GetStopArrivals computes "now" internally.
	loc, _ := time.LoadLocation("Europe/Rome")
	nowLocal := time.Now().In(loc)
	// Choose two departures safely in the next 15-40 minutes (wraps naturally >24:00:00 if late night).
	baseSec := nowLocal.Hour()*3600 + nowLocal.Minute()*60
	dep1Sec := baseSec + 900  // +15 min
	dep2Sec := baseSec + 2400 // +40 min

	pbMsg := &gtfspb.FeedMessage{
		Header: &gtfspb.FeedHeader{
			GtfsRealtimeVersion: strRef("2.0"),
			Timestamp:           proto.Uint64(uint64(time.Now().Unix())),
		},
		Entity: []*gtfspb.FeedEntity{
			{
				Id: strRef("tu-delay"),
				TripUpdate: &gtfspb.TripUpdate{
					Trip: &gtfspb.TripDescriptor{
						TripId:               strRef("TRIP_RV2015"),
						RouteId:              strRef("R_RV"),
						ScheduleRelationship: gtfspb.TripDescriptor_SCHEDULED.Enum(),
					},
					StopTimeUpdate: []*gtfspb.TripUpdate_StopTimeUpdate{
						{
							StopId:       strRef("ST_RAIL"),
							StopSequence: proto.Uint32(1),
							Departure:    &gtfspb.TripUpdate_StopTimeEvent{Delay: proto.Int32(300)}, // +5m
						},
					},
				},
			},
			{
				Id: strRef("tu-cancel"),
				TripUpdate: &gtfspb.TripUpdate{
					Trip: &gtfspb.TripDescriptor{
						TripId:               strRef("TRIP_RV2017"),
						RouteId:              strRef("R_RV"),
						ScheduleRelationship: gtfspb.TripDescriptor_CANCELED.Enum(),
					},
				},
			},
		},
	}
	pbBytes, err := proto.Marshal(pbMsg)
	if err != nil {
		t.Fatalf("marshal pb: %v", err)
	}

	zipBytes := buildTestZipBytes(t, map[string]string{
		"agency.txt":   "agency_id,agency_name,agency_url,agency_timezone\nTI,Trenitalia,https://trenitalia.com,Europe/Rome\n",
		"stops.txt":    "stop_id,stop_code,stop_name,stop_lat,stop_lon\nST_RAIL,TPN,Torino Porta Nuova,45.0620,7.6780\nST_END,MIL,Milano Centrale,45.4859,9.2043\n",
		"routes.txt":   "route_id,route_short_name,route_long_name,route_type\nR_RV,RV 2015,Torino - Milano,2\n",
		"calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20200101,20351231\n",
		"trips.txt":    "route_id,service_id,trip_id,trip_headsign,shape_id\nR_RV,DAILY,TRIP_RV2015,MILANO CENTRALE,SH1\nR_RV,DAILY,TRIP_RV2017,GENOVA BRIGNOLE,SH1\n",
		"shapes.txt":   "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH1,45.0620,7.6780,1\nSH1,45.2000,8.4000,2\nSH1,45.4859,9.2043,3\n",
		"stop_times.txt": fmt.Sprintf(
			"trip_id,arrival_time,departure_time,stop_id,stop_sequence\nTRIP_RV2015,%s,%s,ST_RAIL,1\nTRIP_RV2015,%s,%s,ST_END,2\nTRIP_RV2017,%s,%s,ST_RAIL,1\nTRIP_RV2017,%s,%s,ST_END,2\n",
			formatClockSec(dep1Sec), formatClockSec(dep1Sec),
			formatClockSec(dep1Sec+3600), formatClockSec(dep1Sec+3600),
			formatClockSec(dep2Sec), formatClockSec(dep2Sec),
			formatClockSec(dep2Sec+3600), formatClockSec(dep2Sec+3600),
		),
	})

	apiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/tu.pb":
			w.Header().Set("Content-Type", "application/x-protobuf")
			_, _ = w.Write(pbBytes)
		case r.URL.Path == "/gtfs.zip":
			w.Header().Set("Content-Type", "application/zip")
			_, _ = w.Write(zipBytes)
		case strings.Contains(r.URL.Path, "/cercaStazione/"):
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "S00219", "nomeLungo": "TORINO PORTA NUOVA", "nomeBreve": "Torino P.N."},
			})
		case strings.Contains(r.URL.Path, "/partenze/S00219/"):
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{
					"numeroTreno":        2015,
					"categoria":          "RV",
					"destinazione":       "MILANO CENTRALE",
					"binarioEffettivo":   "7",
					"binarioProgrammato": "4",
					"ritardo":            5,
				},
			})
		case strings.Contains(r.URL.Path, "/arrivi/S00219/"):
			_ = json.NewEncoder(w).Encode([]any{})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer apiSrv.Close()

	st := store.NewSpatialStore(120_000)
	st.Upsert(models.VehicleRecord{
		ID:        "italia-trenitalia:rv2015",
		Type:      models.VehicleTrain,
		Callsign:  "RV 2015",
		Lat:       45.060,
		Lon:       7.675,
		UpdatedAt: time.Now().UnixMilli(),
		Meta: &models.VehicleMeta{
			RouteID:    "RV 2015",
			RawRouteID: "R_RV",
			TripID:     "TRIP_RV2015",
		},
	})

	feedCfg := testFeedConfig("italia-trenitalia", models.VehicleTrain, &models.BoundingBox{
		MinLat: 44.0, MaxLat: 46.5, MinLon: 7.0, MaxLon: 10.0,
	}, apiSrv.URL+"/gtfs.zip", apiSrv.URL+"/tu.pb")

	vt := NewViaggiatrenoService(
		WithViaggiatrenoBaseURL(apiSrv.URL),
		WithViaggiatrenoHTTPClient(apiSrv.Client()),
	)
	zl := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{HTTPClient: apiSrv.Client(), DisableDiskCache: true})
	svc := NewService(st, []*config.TransitFeedConfig{feedCfg}, ServiceOptions{
		ZipLoader:         zl,
		HTTPClient:        apiSrv.Client(),
		Viaggiatreno:      vt,
		AllowViaggiatreno: boolRef(true),
		DiskCacheEnabled:  boolRef(false),
	})

	resp, err := svc.GetStopArrivals(context.Background(), "ST_RAIL", StopArrivalsOptions{
		FeedID:          "italia-trenitalia",
		Name:            "Torino Porta Nuova",
		Lat:             floatRef(45.0620),
		Lon:             floatRef(7.6780),
		IncludeSiblings: boolRef(false),
	})
	if err != nil {
		t.Fatalf("GetStopArrivals error: %v", err)
	}
	if resp == nil || len(resp.Arrivals) < 2 {
		t.Fatalf("expected >=2 arrivals for ST_RAIL, got %+v", resp)
	}

	var got2015, got2017 *models.StopArrivalInfo
	for i := range resp.Arrivals {
		a := &resp.Arrivals[i]
		if a.TripID == "TRIP_RV2015" {
			got2015 = a
		}
		if a.TripID == "TRIP_RV2017" {
			got2017 = a
		}
	}
	if got2015 == nil {
		t.Fatalf("expected TRIP_RV2015 in arrivals: %+v", resp.Arrivals)
	}
	if got2015.IsLive == nil || !*got2015.IsLive || got2015.DelaySec == nil || *got2015.DelaySec != 300 {
		t.Fatalf("expected TRIP_RV2015 IsLive=true delay=300s, got %+v", got2015)
	}
	if got2015.PlatformLabel != "Bin. 7" && got2015.PlatformLabel != "7" {
		t.Fatalf("expected Viaggiatreno platform 7 enriched on RV 2015, got %q", got2015.PlatformLabel)
	}
	if got2017 == nil || got2017.IsCancelled == nil || !*got2017.IsCancelled {
		t.Fatalf("expected TRIP_RV2017 IsCancelled=true, got %+v", got2017)
	}
	if len(resp.LineShapes) == 0 || len(resp.ServingVehicleIDs) == 0 {
		t.Fatalf("expected LineShapes and ServingVehicleIDs populated, got shapes=%d veh=%d", len(resp.LineShapes), len(resp.ServingVehicleIDs))
	}
}

func TestGetVehicleRoute_And_GetTripStatus(t *testing.T) {
	loc, _ := time.LoadLocation("Europe/Rome")
	nowLocal := time.Now().In(loc)
	secBase := nowLocal.Hour()*3600 + nowLocal.Minute()*60
	if secBase < 600 {
		secBase += 86400
	}

	pbMsg := &gtfspb.FeedMessage{
		Header: &gtfspb.FeedHeader{GtfsRealtimeVersion: strRef("2.0")},
		Entity: []*gtfspb.FeedEntity{
			{
				Id: strRef("tu-bus13"),
				TripUpdate: &gtfspb.TripUpdate{
					Trip: &gtfspb.TripDescriptor{
						TripId:  strRef("TRIP13"),
						RouteId: strRef("R13"),
					},
					StopTimeUpdate: []*gtfspb.TripUpdate_StopTimeUpdate{
						// Intentional stopSequence == 0 to verify stop_id matching works without collapsing sequence!
						{
							StopId:       strRef("B2"),
							StopSequence: proto.Uint32(0),
							Arrival:      &gtfspb.TripUpdate_StopTimeEvent{Delay: proto.Int32(120)},
						},
					},
				},
			},
		},
	}
	pbBytes, err := proto.Marshal(pbMsg)
	if err != nil {
		t.Fatalf("marshal pb: %v", err)
	}

	// Build a ZIP + also seed SQLite for GetVehicleRoute + GetTripStatus.
	zipFiles := map[string]string{
		"agency.txt":   "agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,https://gtt.to.it,Europe/Rome\n",
		"stops.txt":    "stop_id,stop_code,stop_name,stop_lat,stop_lon\nB1,101,Piazza Statuto,45.0760,7.6710\nB2,102,Piazza Castello,45.0710,7.6860\nB3,103,Gran Madre,45.0625,7.6985\n",
		"routes.txt":   "route_id,route_short_name,route_long_name,route_type\nR13,13,Statuto - Gran Madre,3\n",
		"calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nSVC1,1,1,1,1,1,1,1,20200101,20351231\n",
		"trips.txt":    "route_id,service_id,trip_id,trip_headsign,shape_id,direction_id\nR13,SVC1,TRIP13,Gran Madre,SH13,0\n",
		"shapes.txt":   "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH13,45.0760,7.6710,1\nSH13,45.0710,7.6860,2\nSH13,45.0625,7.6985,3\n",
		"stop_times.txt": fmt.Sprintf(
			"trip_id,arrival_time,departure_time,stop_id,stop_sequence\nTRIP13,%s,%s,B1,1\nTRIP13,%s,%s,B2,2\nTRIP13,%s,%s,B3,3\n",
			formatClockSec(secBase-300), formatClockSec(secBase-300),
			formatClockSec(secBase+180), formatClockSec(secBase+180),
			formatClockSec(secBase+600), formatClockSec(secBase+600),
		),
	}
	zipBytes := buildTestZipBytes(t, zipFiles)

	// Mock ADSBDB + OSRM/HTTP servers.
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/gtfs.zip":
			w.Header().Set("Content-Type", "application/zip")
			_, _ = w.Write(zipBytes)
		case r.URL.Path == "/tu.pb":
			w.Header().Set("Content-Type", "application/x-protobuf")
			_, _ = w.Write(pbBytes)
		case strings.Contains(r.URL.Path, "/v0/callsign/ITY123"):
			_ = json.NewEncoder(w).Encode(map[string]any{
				"response": map[string]any{
					"flightroute": map[string]any{
						"callsign": "ITY123",
						"airline":  map[string]any{"name": "ITA Airways", "icao": "ITY", "iata": "AZ"},
						"origin": map[string]any{
							"name": "Torino Caselle", "municipality": "Torino",
							"iata_code": "TRN", "icao_code": "LIMF",
							"latitude": 45.2008, "longitude": 7.6496,
						},
						"destination": map[string]any{
							"name": "Roma Fiumicino", "municipality": "Roma",
							"iata_code": "FCO", "icao_code": "LIRF",
							"latitude": 41.8003, "longitude": 12.2389,
						},
					},
				},
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	st := store.NewSpatialStore(120_000)
	st.Upsert(models.VehicleRecord{
		ID:        "gtt-veh:13-live",
		Type:      models.VehicleBus,
		Callsign:  "13",
		Lat:       45.0740,
		Lon:       7.6765,
		Speed:     24,
		Heading:   125,
		UpdatedAt: time.Now().UnixMilli(),
		Meta: &models.VehicleMeta{
			RouteID:    "13",
			RawRouteID: "R13",
			TripID:     "TRIP13",
			StopID:     "B2",
		},
	})
	st.Upsert(models.VehicleRecord{
		ID:        "opensky:icao-abc",
		Type:      models.VehicleAircraft,
		Callsign:  "ITY123",
		Lat:       44.5,
		Lon:       8.9,
		UpdatedAt: time.Now().UnixMilli(),
		Meta:      &models.VehicleMeta{VehicleRawID: "4cab99"},
	})

	zl := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{HTTPClient: srv.Client(), DisableDiskCache: true})
	flightEnr := poi.NewFlightEnrichmentService(
		poi.WithFlightHTTPClient(srv.Client()),
		poi.WithFlightBaseURLs(srv.URL, srv.URL, srv.URL),
	)
	shipEnr := poi.NewShipEnrichmentService(
		poi.WithShipHTTPClient(srv.Client()),
		poi.WithShipBaseURLs(srv.URL, srv.URL),
	)

	feedCfg := testFeedConfig("gtt-veh", models.VehicleBus, &models.BoundingBox{
		MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8,
	}, srv.URL+"/gtfs.zip", srv.URL+"/tu.pb")

	svc := NewService(st, []*config.TransitFeedConfig{feedCfg}, ServiceOptions{
		ZipLoader:            zl,
		HTTPClient:           srv.Client(),
		FlightEnrichment:     flightEnr,
		ShipEnrichment:       shipEnr,
		AllowViaggiatreno:    boolRef(false),
		AllowNetworkGeometry: boolRef(false),
		DiskCacheEnabled:     boolRef(false),
	})

	det, err := svc.GetVehicleRoute(context.Background(), "gtt-veh:13-live")
	if err != nil || det == nil {
		t.Fatalf("GetVehicleRoute GTFS error: %v", err)
	}
	if det.Destination != "Gran Madre" || len(det.AllStops) != 3 {
		t.Fatalf("unexpected GTFS route details: %+v", det)
	}
	if det.AllStops[1].DelaySec == nil || *det.AllStops[1].DelaySec != 120 {
		t.Fatalf("expected stop B2 delay=120s despite stopSequence=0, got %+v", det.AllStops[1])
	}
	if det.AllStops[0].IsPassed == nil || !*det.AllStops[0].IsPassed ||
		det.AllStops[1].IsNext == nil || !*det.AllStops[1].IsNext ||
		(det.AllStops[2].IsNext != nil && *det.AllStops[2].IsNext) {
		t.Fatalf("unexpected stop progression around current stop B1: stops=%+v", det.AllStops)
	}

	// Verify GetTripStatus synthesizes vehicle when queried solely by feedID + tripID.
	tsRes, err := svc.GetTripStatus(context.Background(), "gtt-veh", "TRIP13", TripStatusOptions{Line: "13", Destination: "Gran Madre"})
	if err != nil || tsRes == nil {
		t.Fatalf("GetTripStatus error: %v", err)
	}
	if len(tsRes.Route.AllStops) != 3 || tsRes.Vehicle.Type != models.VehicleBus {
		t.Fatalf("unexpected GetTripStatus result: %+v", tsRes)
	}

	// Verify FlightEnrichment path on VehiclePlane.
	planeRoute, err := svc.GetVehicleRoute(context.Background(), "opensky:icao-abc")
	if err != nil || planeRoute == nil {
		t.Fatalf("GetVehicleRoute plane error: %v", err)
	}
	if planeRoute.Destination == "" || planeRoute.FlightInfo == nil || planeRoute.FlightInfo.OriginAirport == nil || planeRoute.FlightInfo.OriginAirport.IATA != "TRN" {
		t.Fatalf("expected enriched flight origin/dest from ADSBDB, got %+v", planeRoute)
	}

	// Verify ShipEnrichment path on VehicleShip.
	st.Upsert(models.VehicleRecord{
		ID:        "ais:mmsi-2470001",
		Type:      models.VehicleShip,
		Callsign:  "M/N TIRRENO",
		Lat:       44.405,
		Lon:       8.920,
		Speed:     18,
		Heading:   145,
		UpdatedAt: time.Now().UnixMilli(),
		Meta:      &models.VehicleMeta{MMSI: "2470001", Destination: "OLBIA", Origin: "GENOVA"},
	})
	shipRoute, err := svc.GetVehicleRoute(context.Background(), "ais:mmsi-2470001")
	if err != nil || shipRoute == nil || shipRoute.Destination == "" {
		t.Fatalf("expected enriched ship route, got det=%+v err=%v", shipRoute, err)
	}

	// Unknown vehicle returns nil without panic.
	missing, err := svc.GetVehicleRoute(context.Background(), "does-not-exist")
	if err != nil || missing != nil {
		t.Fatalf("expected nil,nil for missing vehicle, got det=%+v err=%v", missing, err)
	}
}

func TestPlannerAndLineAPIs(t *testing.T) {
	nowMs, _, secBase := deterministicRomeWindow(14, 0)

	// Two-leg network in Torino:
	// Bus 10: O_STOP (14:15) -> HUB_BUS (14:25)
	// Metro M1: HUB_METRO (14:32) -> D_STOP (14:42)
	// Also test pathways inside HUB station + direct query + ArriveByMs.
	files := map[string]string{
		"agency.txt":   "agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,https://gtt.to.it,Europe/Rome\n",
		"stops.txt":    "stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type,parent_station\nO_STOP,O1,Corso Duca,45.0600,7.6600,0,\nHUB_PARENT,HP1,Porta Susa,45.0725,7.6650,1,\nHUB_BUS,HB1,Porta Susa Capolinea,45.0724,7.6649,0,HUB_PARENT\nHUB_METRO,HM1,Porta Susa Metro,45.0726,7.6651,0,HUB_PARENT\nD_STOP,D1,Piazza Vittorio,45.0650,7.6950,0,\n",
		"pathways.txt": "pathway_id,from_stop_id,to_stop_id,pathway_mode,is_bidirectional,length,traversal_time\nPW1,HUB_BUS,HUB_METRO,2,1,120,95\nPW_E,HUB_PARENT,HUB_METRO,4,1,60,55\n",
		"routes.txt":   "route_id,route_short_name,route_long_name,route_type\nR10,10,Corso Duca - Porta Susa,3\nRM1,M1,Fermi - Piazza Vittorio,1\n",
		"calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nSVC1,1,1,1,1,1,1,1,20200101,20351231\n",
		"trips.txt":    "route_id,service_id,trip_id,trip_headsign,shape_id,direction_id\nR10,SVC1,T10_A,Porta Susa,SH10,0\nRM1,SVC1,TM1_A,Piazza Vittorio,SHM1,0\n",
		"shapes.txt":   "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH10,45.0600,7.6600,1\nSH10,45.0724,7.6649,2\nSHM1,45.0726,7.6651,1\nSHM1,45.0650,7.6950,2\n",
		"stop_times.txt": fmt.Sprintf(
			"trip_id,arrival_time,departure_time,stop_id,stop_sequence\n"+
				"T10_A,%s,%s,O_STOP,1\n"+
				"T10_A,%s,%s,HUB_BUS,2\n"+
				"TM1_A,%s,%s,HUB_METRO,1\n"+
				"TM1_A,%s,%s,D_STOP,2\n",
			formatClockSec(secBase+900), formatClockSec(secBase+900),
			formatClockSec(secBase+1500), formatClockSec(secBase+1500),
			formatClockSec(secBase+1920), formatClockSec(secBase+1920),
			formatClockSec(secBase+2520), formatClockSec(secBase+2520),
		),
	}
	zipBytes := buildTestZipBytes(t, files)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/gtfs.zip" {
			w.Header().Set("Content-Type", "application/zip")
			_, _ = w.Write(zipBytes)
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer srv.Close()

	cacheDir := t.TempDir()
	zl := gtfs.NewZipLoader(gtfs.ZipLoaderOptions{CacheDir: cacheDir, HTTPClient: srv.Client()})
	sqlStore := gtfs.NewSQLiteStore(gtfs.SQLiteStoreOptions{CacheDir: cacheDir, Enabled: boolRef(true), ZipLoader: zl})
	t.Cleanup(sqlStore.CloseAll)

	feedCfg := testFeedConfig("gtt-planner", models.VehicleBus, &models.BoundingBox{
		MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8,
	}, srv.URL+"/gtfs.zip", "")

	svc := NewService(nil, []*config.TransitFeedConfig{feedCfg}, ServiceOptions{
		SQLiteStore:          sqlStore,
		ZipLoader:            zl,
		HTTPClient:           srv.Client(),
		CacheDir:             cacheDir,
		AllowViaggiatreno:    boolRef(false),
		AllowNetworkGeometry: boolRef(false),
	})

	ctx := context.Background()
	svc.RegisterStopTypeOverrides("gtt-planner", map[string]models.VehicleType{
		"HUB_METRO": models.VehicleMetro,
	})
	idx := gtfs.BuildCompactGtfsIndex(files)
	svc.SeedGtfsStaticIndex("gtt-planner", idx)

	// Pathway transfer estimate check (PW1 = 95s, 120m).
	xfer := EstimateTransferPlatformAccess(
		idx, idx,
		"HUB_BUS", "HUB_METRO",
		"Porta Susa Capolinea", "Porta Susa Metro",
		45.0724, 7.6649,
		45.0726, 7.6651,
		models.VehicleBus, models.VehicleMetro,
		true, "", "",
	)
	if xfer.Source != "gtfs_pathways" || xfer.ExtraDurationSec != 95 {
		t.Fatalf("expected gtfs_pathways transfer 95s, got %+v", xfer)
	}

	// FindNearbyStop & FindStopsNear.
	near, err := svc.FindNearbyStop(ctx, 45.0725, 7.6650, 300, "Metro", "metro")
	if err != nil || near == nil || near.StopID != "HUB_METRO" {
		t.Fatalf("expected HUB_METRO with preferType=metro, got %+v err=%v", near, err)
	}
	nearList, err := svc.FindStopsNear(ctx, 45.0725, 7.6650, 2000, 10, false)
	if err != nil || len(nearList) == 0 {
		t.Fatalf("expected nearby stops, got len=%d err=%v", len(nearList), err)
	}

	// GetLineShape, GetLinesInBounds, GetLineTimetable.
	shape, err := svc.GetLineShape(ctx, "gtt-planner", "M1")
	if err != nil || len(shape) != 2 {
		t.Fatalf("expected 2-point M1 shape, got len=%d err=%v", len(shape), err)
	}
	linesArea, err := svc.GetLinesInBounds(ctx, models.BoundingBox{MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8}, 10)
	if err != nil || len(linesArea) < 2 {
		t.Fatalf("expected >=2 lines in area, got len=%d err=%v", len(linesArea), err)
	}
	tt, err := svc.GetLineTimetable(ctx, "gtt-planner", "M1", LineTimetableOptions{NowMs: int64Ref(nowMs)})
	if err != nil || tt == nil || len(tt.Directions) == 0 || len(tt.Directions[0].Trips) == 0 {
		t.Fatalf("expected M1 timetable with >=1 direction & trip, got %+v err=%v", tt, err)
	}

	// Direct itinerary (O_STOP -> HUB_BUS via Line 10).
	directOpts, err := svc.QueryTransitItineraries(
		ctx,
		models.TripPlannerPoint{Name: "Casa", Lat: 45.0601, Lon: 7.6601},
		models.TripPlannerPoint{Name: "Porta Susa", Lat: 45.0725, Lon: 7.6650},
		nowMs,
		TransitQueryOptions{MaxOptions: 3},
	)
	if err != nil || len(directOpts) == 0 {
		t.Fatalf("expected direct transit option for 10, got len=%d err=%v", len(directOpts), err)
	}
	if len(directOpts[0].Legs) < 1 {
		t.Fatalf("expected transit leg in direct option: %+v", directOpts[0])
	}

	// 1-transfer itinerary (O_STOP -> Bus 10 -> HUB -> Metro M1 -> D_STOP).
	xferOpts, err := svc.QueryTransitItineraries(
		ctx,
		models.TripPlannerPoint{Name: "Partenza", Lat: 45.0601, Lon: 7.6601},
		models.TripPlannerPoint{Name: "Vittorio", Lat: 45.0651, Lon: 7.6949},
		nowMs,
		TransitQueryOptions{MaxOptions: 4},
	)
	if err != nil || len(xferOpts) == 0 {
		t.Fatalf("expected 1-transfer itinerary (10 -> M1), got len=%d err=%v", len(xferOpts), err)
	}
	hasTransfer := false
	for _, opt := range xferOpts {
		transitCnt := 0
		for _, leg := range opt.Legs {
			if leg.Mode == "transit" {
				transitCnt++
			}
		}
		if transitCnt >= 2 && opt.Transfers >= 1 {
			hasTransfer = true
			break
		}
	}
	if !hasTransfer {
		t.Fatalf("expected 2-transit-leg transfer option in results, got %+v", xferOpts)
	}

	// ArriveByMs query anchored right after M1 arrives at D_STOP (+45 min).
	arriveTargetMs := nowMs + 3600*1000
	arrOpts, err := svc.QueryTransitItineraries(
		ctx,
		models.TripPlannerPoint{Name: "Partenza", Lat: 45.0601, Lon: 7.6601},
		models.TripPlannerPoint{Name: "Vittorio", Lat: 45.0651, Lon: 7.6949},
		nowMs,
		TransitQueryOptions{MaxOptions: 3, ArriveByMs: &arriveTargetMs},
	)
	if err != nil || len(arrOpts) == 0 {
		t.Fatalf("expected ArriveByMs itinerary, got len=%d err=%v", len(arrOpts), err)
	}
}
