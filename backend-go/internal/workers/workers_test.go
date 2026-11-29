package workers

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"math"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
	"time"

	"github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"github.com/coder/websocket"
	"google.golang.org/protobuf/proto"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/store"
)

func buildTestZipBytes(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("create zip entry %s: %v", name, err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatalf("write zip entry %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip: %v", err)
	}
	return buf.Bytes()
}

type mockScheduleSynthesizer struct {
	mu               sync.Mutex
	liveProviders    map[string]LiveRouteProviderFunc
	stopProviders    map[string]ScheduledStopProviderFunc
	tripProviders    map[string]ScheduledTripProviderFunc
	registeredFeeds  []*config.TransitFeedConfig
	seededIndexes    map[string]*CompactGtfsIndex
	stopTypeOverride map[string]map[string]models.VehicleType
}

func newMockSynthesizer() *mockScheduleSynthesizer {
	return &mockScheduleSynthesizer{
		liveProviders:    make(map[string]LiveRouteProviderFunc),
		stopProviders:    make(map[string]ScheduledStopProviderFunc),
		tripProviders:    make(map[string]ScheduledTripProviderFunc),
		seededIndexes:    make(map[string]*CompactGtfsIndex),
		stopTypeOverride: make(map[string]map[string]models.VehicleType),
	}
}

func (m *mockScheduleSynthesizer) RegisterLiveRouteProvider(sourceID string, provider LiveRouteProviderFunc) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.liveProviders[sourceID] = provider
}

func (m *mockScheduleSynthesizer) RegisterScheduledStopProvider(sourceID string, provider ScheduledStopProviderFunc) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stopProviders[sourceID] = provider
}

func (m *mockScheduleSynthesizer) RegisterScheduledTripProvider(sourceID string, provider ScheduledTripProviderFunc) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.tripProviders[sourceID] = provider
}

func (m *mockScheduleSynthesizer) RegisterFeeds(feeds []*config.TransitFeedConfig) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.registeredFeeds = append(m.registeredFeeds, feeds...)
}

func (m *mockScheduleSynthesizer) SeedStaticIndex(feedID string, index *CompactGtfsIndex) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seededIndexes[feedID] = index
}

func (m *mockScheduleSynthesizer) RegisterStopTypeOverrides(feedID string, overrides map[string]models.VehicleType) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.stopTypeOverride[feedID] = overrides
}

func TestTransitWorkerGtfsRtAndStationaryHeading(t *testing.T) {
	var mu sync.Mutex
	bearingVal := float32(92)
	speedVal := float32(7.5)
	includePosExtras := true

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		mu.Lock()
		hasExtras := includePosExtras
		b := bearingVal
		s := speedVal
		mu.Unlock()

		lat := float32(45.0703)
		lon := float32(7.6869)
		dir := uint32(0)
		seq := uint32(8)
		status := gtfs.VehiclePosition_IN_TRANSIT_TO

		pos := &gtfs.Position{
			Latitude:  &lat,
			Longitude: &lon,
		}
		if hasExtras {
			pos.Bearing = &b
			pos.Speed = &s
		}

		msg := &gtfs.FeedMessage{
			Header: &gtfs.FeedHeader{
				GtfsRealtimeVersion: proto.String("2.0"),
			},
			Entity: []*gtfs.FeedEntity{
				{
					Id: proto.String("entity-1"),
					Vehicle: &gtfs.VehiclePosition{
						Trip: &gtfs.TripDescriptor{
							TripId:      proto.String("T_15_A"),
							RouteId:     proto.String("15U"),
							DirectionId: &dir,
						},
						Vehicle: &gtfs.VehicleDescriptor{
							Id:    proto.String("3210"),
							Label: proto.String("15"),
						},
						Position:            pos,
						StopId:              proto.String("STOP_CASTELLO"),
						CurrentStopSequence: &seq,
						CurrentStatus:       &status,
					},
				},
			},
		}
		raw, err := proto.Marshal(msg)
		if err != nil {
			t.Fatal(err)
		}
		w.Header().Set("Content-Type", "application/x-protobuf")
		_, _ = w.Write(raw)
	}))
	defer srv.Close()

	classifier := config.BuildFeedClassifier(config.FeedDefinitionJSON{
		ID:          "torino-gtt",
		Operator:    "GTT Torino",
		DefaultType: models.VehicleBus,
		Classification: &config.FeedClassificationJSON{
			StripSuffixRegex: `U$`,
			Rules: []config.ClassificationRuleJSON{
				{
					Routes:         []string{"15"},
					Type:           models.VehicleTram,
					CallsignPrefix: "Tram",
				},
			},
		},
	})

	feedCfg := &config.TransitFeedConfig{
		ID:          "torino-gtt",
		City:        "Torino",
		Operator:    "GTT Torino",
		URL:         srv.URL,
		DefaultType: models.VehicleBus,
		Classifier:  classifier,
	}

	st := store.NewSpatialStore(60_000)
	worker := NewTransitWorkerWithOptions(st, TransitOptions{
		Feeds:      []*config.TransitFeedConfig{feedCfg},
		HTTPClient: srv.Client(),
	})

	worker.PollAll(context.Background())

	rec, ok := st.Get("torino-gtt:3210")
	if !ok {
		t.Fatalf("expected torino-gtt:3210 in store")
	}
	if rec.Type != models.VehicleTram || rec.Callsign != "Tram 15" || rec.Heading != 92 {
		t.Fatalf("unexpected tram record: %+v", rec)
	}
	if rec.Meta == nil || rec.Meta.TripID != "T_15_A" || rec.Meta.RawRouteID != "15U" || rec.Meta.StopID != "STOP_CASTELLO" {
		t.Fatalf("unexpected meta: %+v", rec.Meta)
	}

	// Simulate stationary stop 10 seconds later without bearing/speed in feed.
	rec.UpdatedAt = time.Now().UnixMilli() - 10_000
	st.Upsert(rec)
	mu.Lock()
	includePosExtras = false
	mu.Unlock()

	worker.PollAll(context.Background())
	afterStop, ok := st.Get("torino-gtt:3210")
	if !ok {
		t.Fatalf("expected torino-gtt:3210 after stop")
	}
	if afterStop.Speed != 0 || afterStop.Heading != 92 {
		t.Fatalf("expected speed=0 and preserved heading=92, got speed=%v heading=%v", afterStop.Speed, afterStop.Heading)
	}

	// Verify active viewport backoff skips out-of-viewport feed on cycle 2+ (cycle 3 here).
	feedCfg.CoverageBBox = &models.BoundingBox{MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8}
	worker.SetActiveViewportsProvider(func() []models.BoundingBox {
		return []models.BoundingBox{{MinLat: 41.8, MaxLat: 42.0, MinLon: 12.4, MaxLon: 12.6}} // Roma only
	})
	st.Delete("torino-gtt:3210")
	worker.PollAll(context.Background())
	if _, exists := st.Get("torino-gtt:3210"); exists {
		t.Fatalf("expected out-of-viewport feed to back off on cycle 3")
	}
}

func TestTransitWorkerStopOnlyResolutionFromStaticZip(t *testing.T) {
	zipBytes := buildTestZipBytes(t, map[string]string{
		"stops.txt": "stop_id,stop_name,stop_lat,stop_lon\nS1,Stop One,40.7128,-74.0060\nS2,Stop Two,40.7228,-74.0060\n",
	})

	var mux http.ServeMux
	mux.HandleFunc("/static.zip", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/zip")
		_, _ = w.Write(zipBytes)
	})
	mux.HandleFunc("/rt.pb", func(w http.ResponseWriter, _ *http.Request) {
		msg := &gtfs.FeedMessage{
			Header: &gtfs.FeedHeader{GtfsRealtimeVersion: proto.String("2.0")},
			Entity: []*gtfs.FeedEntity{
				{
					Id: proto.String("veh1"),
					Vehicle: &gtfs.VehiclePosition{
						Trip:    &gtfs.TripDescriptor{TripId: proto.String("TRIP1"), RouteId: proto.String("1")},
						Vehicle: &gtfs.VehicleDescriptor{Id: proto.String("M1")},
						StopId:  proto.String("S1"),
					},
				},
				{
					Id: proto.String("tu1"),
					TripUpdate: &gtfs.TripUpdate{
						Trip: &gtfs.TripDescriptor{TripId: proto.String("TRIP1")},
						StopTimeUpdate: []*gtfs.TripUpdate_StopTimeUpdate{
							{StopId: proto.String("S1")},
							{StopId: proto.String("S2")},
						},
					},
				},
			},
		}
		raw, _ := proto.Marshal(msg)
		_, _ = w.Write(raw)
	})

	srv := httptest.NewServer(&mux)
	defer srv.Close()

	st := store.NewSpatialStore(60_000)
	worker := NewTransitWorkerWithOptions(st, TransitOptions{
		Feeds: []*config.TransitFeedConfig{
			{
				ID:            "nyc-mta",
				Operator:      "MTA",
				City:          "New York",
				URL:           srv.URL + "/rt.pb",
				StaticGTFSURL: srv.URL + "/static.zip",
				DefaultType:   models.VehicleMetro,
			},
		},
		HTTPClient: srv.Client(),
	})

	worker.PollAll(context.Background())

	rec, ok := st.Get("nyc-mta:M1")
	if !ok {
		t.Fatalf("expected stop-resolved vehicle nyc-mta:M1")
	}
	if math.Abs(rec.Lat-40.7128) > 1e-4 || rec.Speed != 12 || rec.Heading > 1 {
		t.Fatalf("expected northbound metro at S1 with speed 12, got %+v", rec)
	}
}

func TestFlightWorkerSizeClassificationAndPolling(t *testing.T) {
	openSky8 := 8
	cases := []struct {
		typeCode string
		cat      string
		osCat    *int
		want     models.AircraftSizeCategory
	}{
		{"B77W", "", nil, models.AircraftHeavy},
		{"A388", "", nil, models.AircraftHeavy},
		{"A320", "", nil, models.AircraftMedium},
		{"B738", "", nil, models.AircraftMedium},
		{"AT76", "", nil, models.AircraftRegional},
		{"E190", "", nil, models.AircraftMedium},
		{"E175", "", nil, models.AircraftRegional},
		{"C172", "", nil, models.AircraftLight},
		{"EC45", "", nil, models.AircraftHelicopter},
		{"", "A7", nil, models.AircraftHelicopter},
		{"", "A5", nil, models.AircraftHeavy},
		{"", "", &openSky8, models.AircraftHelicopter},
	}
	for _, tc := range cases {
		if got := ClassifyAircraftSize(tc.typeCode, tc.cat, tc.osCat); got != tc.want {
			t.Fatalf("ClassifyAircraftSize(%q, %q, %v) = %q, want %q", tc.typeCode, tc.cat, tc.osCat, got, tc.want)
		}
	}

	adsbPayload := `{
		"ac": [
			{"hex":"3c6444","flight":"DLH123 ","r":"D-AIXA","t":"A359","alt_baro":32000,"gs":450,"track":310,"lat":45.45,"lon":8.95,"squawk":"1000"},
			{"hex":"4ca111","flight":"HELI1","t":"EC45","category":"A7","alt_baro":"ground","gs":0,"lat":45.50,"lon":9.00}
		]
	}`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("host") == "adsb_fi" {
			w.WriteHeader(http.StatusServiceUnavailable)
			return
		}
		_, _ = w.Write([]byte(adsbPayload))
	}))
	defer srv.Close()

	st := store.NewSpatialStore(60_000)
	fw := NewFlightWorker(st, &FlightOptions{
		HTTPClient: srv.Client(),
		HubsRaw:    "45.45,8.95,100",
		AdsbURLBuilder: func(host, latStr, lonStr string, dist int) string {
			return srv.URL + "?host=" + host + "&lat=" + latStr
		},
	})

	if err := fw.PollTick(context.Background()); err != nil {
		t.Fatalf("PollTick error: %v", err)
	}
	ac, ok := st.Get("air:3c6444")
	if !ok {
		t.Fatalf("expected air:3c6444 in store")
	}
	if ac.Callsign != "DLH123" || ac.Meta.AircraftSize != models.AircraftHeavy || math.Abs(ac.Altitude-32000*0.3048) > 1.0 {
		t.Fatalf("unexpected aircraft record: %+v", ac)
	}
	heli, ok := st.Get("air:4ca111")
	if !ok || heli.Meta.IsHelicopter == nil || !*heli.Meta.IsHelicopter || heli.Altitude != 0 {
		t.Fatalf("expected grounded helicopter record, got %+v", heli)
	}
}

func TestShipWorkerParsersAndAISStreamWS(t *testing.T) {
	owPayload := []byte(`{
		"type": "FeatureCollection",
		"features": [
			{
				"type": "Feature",
				"id": 248159000,
				"geometry": {"type": "Point", "coordinates": [8.9329, 43.9572]},
				"properties": {"mmsi": 248159000, "name": "ZAPPHIRE", "sog": 10, "cog": 167, "heading": 173, "destination": "GENOVA"}
			},
			{
				"type": "Feature",
				"id": 1,
				"geometry": {"type": "Point", "coordinates": [0, 0]},
				"properties": {"mmsi": 1}
			}
		]
	}`)
	ow := ParseOpenWatersFeatures(owPayload, 1000)
	if len(ow) != 1 || ow[0].ID != "ship:248159000" || ow[0].Callsign != "ZAPPHIRE" || ow[0].Heading != 173 || ow[0].Meta.Destination != "GENOVA" {
		t.Fatalf("unexpected OpenWaters parse: %+v", ow)
	}
	if math.Abs(ow[0].Speed-5.14444) > 0.001 {
		t.Fatalf("unexpected knots->m/s conversion: %v", ow[0].Speed)
	}

	dtPayload := []byte(`{
		"type": "FeatureCollection",
		"features": [
			{
				"type": "Feature",
				"mmsi": 230992000,
				"geometry": {"type": "Point", "coordinates": [24.92, 60.15]},
				"properties": {"mmsi": 230992000, "sog": 18, "cog": 12.5, "heading": 511}
			}
		]
	}`)
	dt := ParseDigitrafficFeatures(dtPayload, map[string]DigitrafficVesselMeta{
		"230992000": {Name: "MEGASTAR", Destination: "HELSINKI", CallSign: "OJRI"},
	}, 2000)
	if len(dt) != 1 || dt[0].Callsign != "MEGASTAR" || dt[0].Heading != 12.5 || dt[0].Meta.Destination != "HELSINKI" {
		t.Fatalf("unexpected Digitraffic parse: %+v", dt)
	}

	kdPayload := []byte(`{
		"type": "FeatureCollection",
		"features": [
			{
				"type": "Feature",
				"geometry": {"type": "LineString", "coordinates": [[6.78, 58.08], [6.82, 58.11]]},
				"properties": {"mmsi": 258396000, "ship_name": "POLAR FRIGG", "speed": 0, "cog": 184.8, "true_heading": 317, "destination": "FARSUND"}
			}
		]
	}`)
	kd := ParseKystdatahusetFeatures(kdPayload, 3000)
	if len(kd) != 1 || kd[0].Lat != 58.11 || kd[0].Lon != 6.82 || kd[0].Heading != 317 || kd[0].Meta.Destination != "FARSUND" {
		t.Fatalf("unexpected Kystdatahuset parse: %+v", kd)
	}

	// Test AISStream WebSocket integration via httptest.
	wsSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{InsecureSkipVerify: true})
		if err != nil {
			return
		}
		defer conn.CloseNow()
		_, _, _ = conn.Read(r.Context()) // subscription frame
		pkt := `{"MetaData":{"MMSI":247000111,"ShipName":"COSTA TEST"},"Message":{"PositionReport":{"Latitude":44.4,"Longitude":8.9,"Sog":12.0,"Cog":90,"TrueHeading":95}}}`
		_ = conn.Write(r.Context(), websocket.MessageText, []byte(pkt))
		time.Sleep(150 * time.Millisecond)
	}))
	defer wsSrv.Close()

	st := store.NewSpatialStore(60_000)
	sw := NewShipWorker(st, &ShipOptions{
		APIKey:                  "test-key",
		AISStreamWSURL:          "ws" + wsSrv.URL[len("http"):],
		OpenWatersURL:           "http://127.0.0.1:0/disabled",
		DigitrafficLocationsURL: "http://127.0.0.1:0/disabled",
		DigitrafficVesselsURL:   "http://127.0.0.1:0/disabled",
		KystdatahusetURL:        "http://127.0.0.1:0/disabled",
		HTTPClient:              &http.Client{Timeout: 100 * time.Millisecond},
	})
	sw.Start()
	defer sw.Stop()

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if rec, ok := st.Get("ship:247000111"); ok {
			if rec.Callsign != "COSTA TEST" || rec.Meta.Source != "aisstream" {
				t.Fatalf("unexpected AISStream record: %+v", rec)
			}
			return
		}
		time.Sleep(15 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for AISStream ship record in store")
}

func TestScheduleWorkerSynthesisRtAndTfL(t *testing.T) {
	// Build an expired calendar.txt feed (tests weekday fallback) active around current Europe/Rome clock.
	nowMs := time.Now().UnixMilli()
	clock := GetZonedClock("Europe/Rome", nowMs)
	startSec := clock.SecOfDay - 60
	if startSec < 0 {
		startSec = 0
	}
	midSec := startSec + 120
	endSec := startSec + 240
	fmtClock := func(sec int) string {
		h := sec / 3600
		m := (sec % 3600) / 60
		s := sec % 60
		return string([]byte{
			byte('0' + h/10), byte('0' + h%10), ':',
			byte('0' + m/10), byte('0' + m%10), ':',
			byte('0' + s/10), byte('0' + s%10),
		})
	}

	var weekdayFlags [7]string
	for i := 0; i < 7; i++ {
		if i == clock.WeekdayIdx {
			weekdayFlags[i] = "1"
		} else {
			weekdayFlags[i] = "0"
		}
	}
	calLine := "SVC1," + weekdayFlags[0] + "," + weekdayFlags[1] + "," + weekdayFlags[2] + "," + weekdayFlags[3] + "," + weekdayFlags[4] + "," + weekdayFlags[5] + "," + weekdayFlags[6] + ",20200101,20201231\n"

	zipBytes := buildTestZipBytes(t, map[string]string{
		"agency.txt": "agency_id,agency_name,agency_timezone\nATM,ATM Milano,Europe/Rome\n",
		"routes.txt": "route_id,route_short_name,route_long_name,route_type\nR1,M1,Sesto FS - Rho Fiera,1\n",
		"stops.txt": "stop_id,stop_name,stop_lat,stop_lon\n" +
			"ST1,Duomo M1,45.4642,9.1895\n" +
			"ST2,Cordusio M1,45.4655,9.1862\n" +
			"ST3,Cairoli M1,45.4682,9.1822\n",
		"trips.txt": "route_id,service_id,trip_id,trip_headsign,shape_id\nR1,SVC1,TRIP_M1_1,Rho Fiera,SH1\n",
		"calendar.txt": "service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" + calLine,
		"shapes.txt": "shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n" +
			"SH1,45.4642,9.1895,1\nSH1,45.4655,9.1862,2\nSH1,45.4682,9.1822,3\n",
		"stop_times.txt": "trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
			"TRIP_M1_1," + fmtClock(startSec) + "," + fmtClock(startSec) + ",ST1,1\n" +
			"TRIP_M1_1," + fmtClock(midSec) + "," + fmtClock(midSec) + ",ST2,2\n" +
			"TRIP_M1_1," + fmtClock(endSec) + "," + fmtClock(endSec) + ",ST3,3\n",
	})

	delaySec := int32(30)
	tuMsg := &gtfs.FeedMessage{
		Header: &gtfs.FeedHeader{GtfsRealtimeVersion: proto.String("2.0")},
		Entity: []*gtfs.FeedEntity{
			{
				Id: proto.String("tu1"),
				TripUpdate: &gtfs.TripUpdate{
					Trip:  &gtfs.TripDescriptor{TripId: proto.String("TRIP_M1_1")},
					Delay: &delaySec,
				},
			},
		},
	}
	tuBytes, _ := proto.Marshal(tuMsg)

	var mux http.ServeMux
	mux.HandleFunc("/milano.zip", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(zipBytes)
	})
	mux.HandleFunc("/milano-tu.pb", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(tuBytes)
	})
	mux.HandleFunc("/Line/victoria/StopPoints", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"naptanId": "940GZZLUVIC", "commonName": "Victoria Underground Station", "lat": 51.4965, "lon": -0.1447},
			{"naptanId": "940GZZLUGPK", "commonName": "Green Park Underground Station", "lat": 51.5067, "lon": -0.1428},
		})
	})
	mux.HandleFunc("/Line/victoria/Arrivals", func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"vehicleId": "201", "lineId": "victoria", "lineName": "Victoria", "naptanId": "940GZZLUVIC", "destinationName": "Walthamstow Central", "timeToStation": 45},
			{"vehicleId": "201", "lineId": "victoria", "lineName": "Victoria", "naptanId": "940GZZLUGPK", "destinationName": "Walthamstow Central", "timeToStation": 160},
		})
	})

	srv := httptest.NewServer(&mux)
	defer srv.Close()

	st := store.NewSpatialStore(60_000)
	synth := newMockSynthesizer()

	schedFeed := &config.TransitFeedConfig{
		ID:             "milano-atm",
		Operator:       "ATM Milano",
		City:           "Milano",
		ProviderType:   "gtfs-schedule",
		StaticGTFSURL:  srv.URL + "/milano.zip",
		TripUpdatesURL: srv.URL + "/milano-tu.pb",
		DefaultType:    models.VehicleBus,
		Schedule:       &config.FeedScheduleJSON{Mode: "full"},
	}
	tflFeed := &config.TransitFeedConfig{
		ID:           "london-tfl",
		Operator:     "TfL London Underground",
		City:         "London",
		ProviderType: "tfl-tube",
		DefaultType:  models.VehicleMetro,
		TfLLines:     []string{"victoria"},
	}

	sw := NewScheduleWorker(st, synth, &ScheduleOptions{
		ScheduleFeeds: []*config.TransitFeedConfig{schedFeed},
		TfLFeeds:      []*config.TransitFeedConfig{tflFeed},
		HTTPClient:    srv.Client(),
		TfLBaseURL:    srv.URL,
	})

	if err := sw.LoadSingleScheduleFeed(context.Background(), schedFeed); err != nil {
		t.Fatalf("LoadSingleScheduleFeed error: %v", err)
	}

	// Verify synthesized vehicle in store.
	rec, ok := st.Get("milano-atm:TRIP_M1_1")
	if !ok {
		t.Fatalf("expected milano-atm:TRIP_M1_1 in store")
	}
	if rec.Type != models.VehicleMetro || rec.Callsign != "Metro M1" {
		t.Fatalf("unexpected scheduled metro record: %+v", rec)
	}

	// Verify ScheduleSynthesizer callbacks & route/arrivals/stop_times queries.
	if synth.seededIndexes["milano-atm"] == nil || synth.stopTypeOverride["milano-atm"]["ST1"] != models.VehicleMetro {
		t.Fatalf("expected synthesizer index & stop type overrides to be registered")
	}
	liveProv := synth.liveProviders["milano-atm"]
	if liveProv == nil {
		t.Fatalf("expected live route provider for milano-atm")
	}
	routeDetails := liveProv(rec, nil)
	if routeDetails == nil || len(routeDetails.AllStops) != 3 || len(routeDetails.Shape) != 3 || routeDetails.DelaySec == nil || *routeDetails.DelaySec != 30 {
		t.Fatalf("unexpected scheduled route details: %+v", routeDetails)
	}
	arrivals := synth.stopProviders["milano-atm"]("ST2", "milano-atm", nowMs)
	if len(arrivals) != 1 || arrivals[0].DelaySec == nil || *arrivals[0].DelaySec != 30 || arrivals[0].Line != "M1" {
		t.Fatalf("unexpected stop arrivals: %+v", arrivals)
	}
	stopTimes := synth.tripProviders["milano-atm"]("TRIP_M1_1")
	if len(stopTimes) != 3 || stopTimes[2].StopID != "ST3" {
		t.Fatalf("unexpected trip stop times: %+v", stopTimes)
	}

	// Verify TfL initialization, synthesis, and route details.
	sw.InitTfL(context.Background())
	tflVeh, ok := st.Get("london-tfl:victoria:201")
	if !ok {
		t.Fatalf("expected london-tfl:victoria:201 in store")
	}
	if tflVeh.Type != models.VehicleMetro || tflVeh.Meta.RouteID != "VICTO" {
		t.Fatalf("unexpected TfL vehicle: %+v", tflVeh)
	}
	tflRoute := synth.liveProviders["london-tfl"](tflVeh, nil)
	if tflRoute == nil || len(tflRoute.UpcomingStops) != 2 || tflRoute.Destination != "Walthamstow Central" {
		t.Fatalf("unexpected TfL route details: %+v", tflRoute)
	}

	// Verify enrichScheduledTripIdentity rail brands.
	idx := &CompactGtfsIndex{Stops: map[string]GtfsStopMeta{"StopPoint:OCETGV INOUI-1": {Name: "Lyon Part-Dieu"}}}
	sn, vt, cs, hs, prio := enrichScheduledTripIdentity("fr-sncf", "R1", "6601", models.VehicleTrain, "6601", "", []string{"StopPoint:OCETGV INOUI-1"}, idx)
	if sn != "TGV" || vt != models.VehicleTrain || cs != "TGV INOUI 6601" || hs != "Lyon Part-Dieu" || prio != 0 {
		t.Fatalf("unexpected SNCF enrichment: sn=%q vt=%q cs=%q hs=%q prio=%d", sn, vt, cs, hs, prio)
	}
}
