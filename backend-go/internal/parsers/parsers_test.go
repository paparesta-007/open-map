package parsers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"google.golang.org/protobuf/proto"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/models"
)

type stubStopsCtx struct {
	stops map[string]StopCoord
}

func (s *stubStopsCtx) GetFeedStopsMap(_ context.Context, _ *config.TransitFeedConfig) (map[string]StopCoord, error) {
	return s.stops, nil
}

func TestGetFeedParserAndHeaderScoping(t *testing.T) {
	reg, err := config.LoadFeedRegistry("")
	if err != nil {
		t.Fatalf("LoadFeedRegistry failed: %v", err)
	}

	torino := reg.AllByID["torino-gtt"]
	if torino == nil {
		t.Fatalf("expected torino-gtt feed config")
	}
	if got := GetFeedParser(torino).ID(); got != "gtt-direct" {
		t.Fatalf("expected gtt-direct parser for torino-gtt, got %q", got)
	}

	roma := reg.AllByID["roma-atac"]
	if roma == nil {
		t.Fatalf("expected roma-atac feed config")
	}
	if got := GetFeedParser(roma).ID(); got != "gtfs-rt" {
		t.Fatalf("expected gtfs-rt parser for roma-atac, got %q", got)
	}

	configured := map[string]string{
		"X-BusOne-Client": "GlobalTransit3D/1.0",
		"X-BusOne-Use":    "non-commercial",
		"X-Custom-Header": "keep-me",
	}

	directHeaders := BuildHeadersForURL("https://percorsieorari.gtt.to.it/das_gtfsrt/vehicle_position.aspx", configured, "")
	if _, ok := directHeaders["X-BusOne-Client"]; ok {
		t.Fatalf("X-BusOne-Client leaked to direct URL")
	}
	if _, ok := directHeaders["X-BusOne-Use"]; ok {
		t.Fatalf("X-BusOne-Use leaked to direct URL")
	}
	if directHeaders["X-Custom-Header"] != "keep-me" {
		t.Fatalf("expected X-Custom-Header to be preserved")
	}

	busoneHeaders := BuildHeadersForURL("https://proxy.busone.app/gtt/gtfs-rt/vehicle-positions.pb", configured, "")
	if busoneHeaders["X-BusOne-Client"] != "GlobalTransit3D/1.0" || busoneHeaders["X-BusOne-Use"] != "non-commercial" {
		t.Fatalf("expected BusOne headers on busone.app URL, got %+v", busoneHeaders)
	}
}

func TestFetchBufferWithFallback(t *testing.T) {
	var primaryHits atomic.Int32
	primary := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		primaryHits.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer primary.Close()

	fallback := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-BusOne-Client") != "" {
			t.Errorf("unexpected BusOne header on non-busone fallback")
		}
		_, _ = w.Write([]byte("ok-payload"))
	}))
	defer fallback.Close()

	cfg := &config.TransitFeedConfig{
		ID:          "test-feed",
		URL:         primary.URL,
		FallbackURL: fallback.URL,
		Headers:     map[string]string{"X-BusOne-Client": "secret"},
	}

	body, usedURL, err := FetchBufferWithFallback(context.Background(), primary.Client(), cfg, "", 2*time.Second)
	if err != nil {
		t.Fatalf("expected fallback success, got %v", err)
	}
	if string(body) != "ok-payload" || usedURL != fallback.URL || primaryHits.Load() != 1 {
		t.Fatalf("unexpected fallback result: body=%q usedURL=%q hits=%d", string(body), usedURL, primaryHits.Load())
	}
}

func TestDecodeGtfsRtBufferAndStopFallback(t *testing.T) {
	lat := float32(45.0703)
	lon := float32(7.6869)
	bearing := float32(92)
	speed := float32(7.5)
	seq := uint32(8)
	dir := uint32(0)
	status := gtfs.VehiclePosition_IN_TRANSIT_TO

	msg := &gtfs.FeedMessage{
		Header: &gtfs.FeedHeader{
			GtfsRealtimeVersion: proto.String("2.0"),
		},
		Entity: []*gtfs.FeedEntity{
			{
				Id: proto.String("e1"),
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
					Position: &gtfs.Position{
						Latitude:  &lat,
						Longitude: &lon,
						Bearing:   &bearing,
						Speed:     &speed,
					},
					StopId:              proto.String("STOP_CASTELLO"),
					CurrentStopSequence: &seq,
					CurrentStatus:       &status,
				},
			},
			{
				// Stop-only entity (like NYC MTA Subway) resolving from stop map + TripUpdate next stop.
				Id: proto.String("e2"),
				Vehicle: &gtfs.VehiclePosition{
					Trip: &gtfs.TripDescriptor{
						TripId:  proto.String("SUB_1"),
						RouteId: proto.String("1"),
					},
					Vehicle: &gtfs.VehicleDescriptor{
						Id: proto.String("train-9"),
					},
					StopId: proto.String("S1"),
				},
			},
			{
				Id: proto.String("tu-sub-1"),
				TripUpdate: &gtfs.TripUpdate{
					Trip: &gtfs.TripDescriptor{TripId: proto.String("SUB_1")},
					StopTimeUpdate: []*gtfs.TripUpdate_StopTimeUpdate{
						{StopId: proto.String("S1")},
						{StopId: proto.String("S2")},
					},
				},
			},
		},
	}

	raw, err := proto.Marshal(msg)
	if err != nil {
		t.Fatalf("marshal gtfs-rt: %v", err)
	}

	pctx := &stubStopsCtx{
		stops: map[string]StopCoord{
			"S1": {Lat: 40.7128, Lon: -74.0060},
			"S2": {Lat: 40.7200, Lon: -74.0000},
		},
	}
	entities, err := DecodeGtfsRtBuffer(context.Background(), raw, &config.TransitFeedConfig{ID: "test"}, pctx)
	if err != nil {
		t.Fatalf("DecodeGtfsRtBuffer error: %v", err)
	}
	if len(entities) != 2 {
		t.Fatalf("expected 2 decoded entities, got %d", len(entities))
	}

	if entities[0].RawVehicleID != "3210" || entities[0].CurrentStatus != "IN_TRANSIT_TO" || *entities[0].StopSequence != 8 {
		t.Fatalf("unexpected first entity: %+v", entities[0])
	}
	if !entities[1].ResolvedFromStop || entities[1].NextStopCoord == nil || entities[1].NextStopCoord.Lat != 40.7200 {
		t.Fatalf("expected stop-resolved entity with next stop coord, got %+v", entities[1])
	}
}

func TestGttDirectParserJoinsTripUpdatesAndClassifies(t *testing.T) {
	lat := float32(45.068)
	lon := float32(7.679)
	vpMsg := &gtfs.FeedMessage{
		Header: &gtfs.FeedHeader{GtfsRealtimeVersion: proto.String("2.0")},
		Entity: []*gtfs.FeedEntity{
			{
				Id: proto.String("v1"),
				Vehicle: &gtfs.VehiclePosition{
					Trip:    &gtfs.TripDescriptor{RouteId: proto.String("4U")},
					Vehicle: &gtfs.VehicleDescriptor{Id: proto.String("2852U")},
					Position: &gtfs.Position{
						Latitude:  &lat,
						Longitude: &lon,
					},
				},
			},
		},
	}
	vpBytes, err := proto.Marshal(vpMsg)
	if err != nil {
		t.Fatal(err)
	}

	tuSeq := uint32(5)
	tuMsg := &gtfs.FeedMessage{
		Header: &gtfs.FeedHeader{GtfsRealtimeVersion: proto.String("2.0")},
		Entity: []*gtfs.FeedEntity{
			{
				Id: proto.String("tu1"),
				TripUpdate: &gtfs.TripUpdate{
					Trip:    &gtfs.TripDescriptor{TripId: proto.String("GTT_TRIP_42")},
					Vehicle: &gtfs.VehicleDescriptor{Id: proto.String("2852U")},
					StopTimeUpdate: []*gtfs.TripUpdate_StopTimeUpdate{
						{StopSequence: &tuSeq},
					},
				},
			},
		},
	}
	tuBytes, err := proto.Marshal(tuMsg)
	if err != nil {
		t.Fatal(err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/vp":
			_, _ = w.Write(vpBytes)
		case "/tu":
			_, _ = w.Write(tuBytes)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	reg, err := config.LoadFeedRegistry("")
	if err != nil {
		t.Fatal(err)
	}
	gtt := reg.AllByID["torino-gtt"]
	cfg := *gtt
	cfg.URL = srv.URL + "/vp"
	cfg.FallbackURL = ""
	cfg.TripUpdatesURL = srv.URL + "/tu"

	parser := NewGttDirectParser(srv.Client())
	entities, err := parser.FetchAndParse(context.Background(), &cfg, nil)
	if err != nil {
		t.Fatalf("FetchAndParse failed: %v", err)
	}
	if len(entities) != 1 {
		t.Fatalf("expected 1 entity, got %d", len(entities))
	}
	ent := entities[0]
	if ent.RawLabel != "2852" || ent.TripID != "GTT_TRIP_42" || ent.StopSequence == nil || *ent.StopSequence != 5 {
		t.Fatalf("unexpected gtt-direct entity: %+v", ent)
	}

	res := ClassifyEntity(cfg.Classifier, models.VehicleBus, ent.RawRouteID, ent.RawLabel, ent.RawVehicleID, nil)
	if res.Type != models.VehicleTram || res.CleanRoute != "4" || res.Callsign != "Tram 4 · 2852" {
		t.Fatalf("unexpected classifier output: %+v", res)
	}
}
