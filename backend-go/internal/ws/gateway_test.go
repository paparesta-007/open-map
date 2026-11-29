package ws

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sort"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"

	"livetracking-backend/internal/models"
	"livetracking-backend/internal/store"
)

func makeTestVehicle(id string, vtype models.VehicleType, lat, lon float64, updatedAt int64) models.VehicleRecord {
	return models.VehicleRecord{
		ID:        id,
		Type:      vtype,
		Callsign:  "Linea " + id,
		Lat:       lat,
		Lon:       lon,
		Altitude:  240,
		Speed:     10,
		Heading:   90,
		UpdatedAt: updatedAt,
		Meta: &models.VehicleMeta{
			Source:  "torino-gtt",
			RouteID: "59",
		},
	}
}

type wsFrame struct {
	Type       string                 `json:"type"`
	Timestamp  int64                  `json:"timestamp"`
	Subscribed *bool                  `json:"subscribed,omitempty"`
	Stats      models.StoreStats      `json:"stats"`
	Vehicles   []models.VehicleRecord `json:"vehicles,omitempty"`
	Upserted   []models.VehicleRecord `json:"upserted,omitempty"`
	Removed    []string               `json:"removed,omitempty"`
}

func readFrame(t *testing.T, conn *websocket.Conn, timeout time.Duration) wsFrame {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()
	_, data, err := conn.Read(ctx)
	if err != nil {
		t.Fatalf("failed to read WS frame: %v", err)
	}
	var frame wsFrame
	if err := json.Unmarshal(data, &frame); err != nil {
		t.Fatalf("failed to unmarshal WS frame %q: %v", string(data), err)
	}
	return frame
}

func readUntil(t *testing.T, conn *websocket.Conn, timeout time.Duration, pred func(wsFrame) bool) wsFrame {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		rem := time.Until(deadline)
		if rem <= 0 {
			break
		}
		ctx, cancel := context.WithTimeout(context.Background(), rem)
		_, data, err := conn.Read(ctx)
		cancel()
		if err != nil {
			t.Fatalf("failed waiting for matching WS frame: %v", err)
		}
		var frame wsFrame
		if err := json.Unmarshal(data, &frame); err != nil {
			t.Fatalf("failed to unmarshal WS frame: %v", err)
		}
		if pred(frame) {
			return frame
		}
	}
	t.Fatalf("timed out waiting for matching WS frame")
	return wsFrame{}
}

func sendSubscribe(t *testing.T, conn *websocket.Conn, msg models.ClientSubscribeMessage) {
	t.Helper()
	if msg.Type == "" {
		msg.Type = "subscribe"
	}
	raw, err := json.Marshal(msg)
	if err != nil {
		t.Fatalf("marshal subscribe: %v", err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := conn.Write(ctx, websocket.MessageText, raw); err != nil {
		t.Fatalf("write subscribe: %v", err)
	}
}

func TestGatewayInitialSnapshotSubscribeDeltaAndListeners(t *testing.T) {
	st := store.NewSpatialStore(120_000)
	now := time.Now().UnixMilli()
	st.UpsertBatch([]models.VehicleRecord{
		makeTestVehicle("v1", models.VehicleBus, 45.061, 7.671, now),
		makeTestVehicle("v2", models.VehicleBus, 45.062, 7.672, now),
		makeTestVehicle("v3", models.VehicleBus, 45.063, 7.673, now),
		makeTestVehicle("v4", models.VehicleBus, 45.064, 7.674, now),
		makeTestVehicle("air1", models.VehicleAircraft, 45.100, 7.700, now),
	})

	gw := NewGateway(st, 60)

	var listenerMu sync.Mutex
	var focusCalls []struct {
		lat   float64
		lon   float64
		types ViewportFocusTypes
	}
	var bboxCalls []struct {
		bbox models.BoundingBox
		alt  float64
	}
	gw.SetViewportFocusListener(func(lat, lon float64, activeTypes ViewportFocusTypes) {
		listenerMu.Lock()
		defer listenerMu.Unlock()
		focusCalls = append(focusCalls, struct {
			lat   float64
			lon   float64
			types ViewportFocusTypes
		}{lat, lon, activeTypes})
	})
	gw.SetViewportBBoxListener(func(bbox models.BoundingBox, altitude float64) {
		listenerMu.Lock()
		defer listenerMu.Unlock()
		bboxCalls = append(bboxCalls, struct {
			bbox models.BoundingBox
			alt  float64
		}{bbox, altitude})
	})

	mux := http.NewServeMux()
	mux.Handle("/ws", gw)
	srv := httptest.NewServer(mux)
	defer srv.Close()

	gw.Start()
	defer gw.Stop()

	wsURL := "ws" + srv.URL[len("http"):] + "/ws"

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	// Connect delta client.
	deltaConn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial delta ws: %v", err)
	}
	defer deltaConn.CloseNow()

	// Connect legacy (non-delta) client.
	legacyConn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("dial legacy ws: %v", err)
	}
	defer legacyConn.CloseNow()

	// 1. Initial frame must have subscribed: false and default filter vehicles (buses, not aircraft).
	initDelta := readFrame(t, deltaConn, 2*time.Second)
	if initDelta.Type != "snapshot" {
		t.Fatalf("expected initial snapshot, got %q", initDelta.Type)
	}
	if initDelta.Subscribed == nil || *initDelta.Subscribed {
		t.Fatalf("expected initial subscribed=false, got %v", initDelta.Subscribed)
	}
	if len(initDelta.Vehicles) != 4 {
		t.Fatalf("expected 4 default-filtered buses on initial snapshot, got %d", len(initDelta.Vehicles))
	}
	if initDelta.Stats.Total != 5 || initDelta.Stats.Bus != 4 || initDelta.Stats.Aircraft != 1 {
		t.Fatalf("unexpected stats on initial snapshot: %+v", initDelta.Stats)
	}

	initLegacy := readFrame(t, legacyConn, 2*time.Second)
	if initLegacy.Subscribed == nil || *initLegacy.Subscribed {
		t.Fatalf("expected legacy initial subscribed=false")
	}

	// 2. Subscribe both clients: delta client with bus+aircraft (checks focus & bbox listeners too).
	alt := 3000.0
	bbox := models.BoundingBox{MinLat: 45.05, MaxLat: 45.08, MinLon: 7.66, MaxLon: 7.70}
	sendSubscribe(t, deltaConn, models.ClientSubscribeMessage{
		Type:     "subscribe",
		BBox:     bbox,
		Altitude: &alt,
		Filters:  []models.VehicleType{models.VehicleBus, models.VehicleAircraft},
		Delta:    true,
	})
	sendSubscribe(t, legacyConn, models.ClientSubscribeMessage{
		Type:     "subscribe",
		BBox:     bbox,
		Altitude: &alt,
		Filters:  []models.VehicleType{models.VehicleBus},
		Delta:    false,
	})

	subDelta := readUntil(t, deltaConn, 2*time.Second, func(f wsFrame) bool {
		return f.Type == "snapshot" && f.Subscribed != nil && *f.Subscribed
	})
	if len(subDelta.Vehicles) != 4 {
		t.Fatalf("expected 4 vehicles inside subscribed bbox, got %d", len(subDelta.Vehicles))
	}

	subLegacy := readUntil(t, legacyConn, 2*time.Second, func(f wsFrame) bool {
		return f.Type == "snapshot" && f.Subscribed != nil && *f.Subscribed
	})
	if len(subLegacy.Vehicles) != 4 {
		t.Fatalf("expected 4 vehicles for legacy client, got %d", len(subLegacy.Vehicles))
	}

	// Verify viewport queries and listeners.
	vps := gw.GetActiveViewports()
	if len(vps) != 2 {
		t.Fatalf("expected 2 active viewports, got %d", len(vps))
	}
	focusPts := gw.GetActiveFocusPoints(models.VehicleAircraft)
	if len(focusPts) != 1 || focusPts[0].RadiusNm != 250 {
		t.Fatalf("expected 1 aircraft focus point with 250nm radius, got %+v", focusPts)
	}
	if !gw.HasActiveSubscribersFor(models.VehicleAircraft) {
		t.Fatalf("expected HasActiveSubscribersFor(aircraft) == true")
	}
	listenerMu.Lock()
	if len(focusCalls) != 1 || !focusCalls[0].types.Aircraft || focusCalls[0].types.Ship {
		listenerMu.Unlock()
		t.Fatalf("unexpected focus listener calls: %+v", focusCalls)
	}
	if len(bboxCalls) != 2 || bboxCalls[0].alt != 3000 {
		listenerMu.Unlock()
		t.Fatalf("unexpected bbox listener calls: %+v", bboxCalls)
	}
	listenerMu.Unlock()

	// 3. Mutate v1 (moved), v2 (removed), v5 (added); v3 & v4 unchanged.
	t2 := time.Now().UnixMilli() + 50
	st.Upsert(makeTestVehicle("v1", models.VehicleBus, 45.0615, 7.6715, t2))
	st.Delete("v2")
	st.Upsert(makeTestVehicle("v5", models.VehicleBus, 45.065, 7.675, t2))

	deltaMsg := readUntil(t, deltaConn, 2*time.Second, func(f wsFrame) bool {
		return f.Type == "delta"
	})
	upsertedIDs := make([]string, 0, len(deltaMsg.Upserted))
	for _, v := range deltaMsg.Upserted {
		upsertedIDs = append(upsertedIDs, v.ID)
	}
	sort.Strings(upsertedIDs)
	removedIDs := append([]string(nil), deltaMsg.Removed...)
	sort.Strings(removedIDs)

	if len(upsertedIDs) != 2 || upsertedIDs[0] != "v1" || upsertedIDs[1] != "v5" {
		t.Fatalf("expected delta upserted [v1 v5], got %v", upsertedIDs)
	}
	if len(removedIDs) != 1 || removedIDs[0] != "v2" {
		t.Fatalf("expected delta removed [v2], got %v", removedIDs)
	}

	// Legacy client receives full snapshot without v2 and with v5.
	legacyUpdate := readUntil(t, legacyConn, 2*time.Second, func(f wsFrame) bool {
		if f.Type != "snapshot" {
			return false
		}
		for _, v := range f.Vehicles {
			if v.ID == "v5" {
				return true
			}
		}
		return false
	})
	for _, v := range legacyUpdate.Vehicles {
		if v.ID == "v2" {
			t.Fatalf("expected removed v2 to be absent in legacy snapshot")
		}
	}

	// 4. Test >80% diff fallback to snapshot: replace >20 vehicles at once.
	var bulk []models.VehicleRecord
	for i := 0; i < 30; i++ {
		id := "bulk-a-" + string(rune('a'+i/26)) + string(rune('a'+i%26))
		bulk = append(bulk, makeTestVehicle(id, models.VehicleBus, 45.060+float64(i)*0.0005, 7.670, t2+100))
	}
	st.UpsertBatch(bulk)

	fallbackSnap := readUntil(t, deltaConn, 2*time.Second, func(f wsFrame) bool {
		return f.Type == "snapshot" && len(f.Vehicles) >= 30
	})
	if fallbackSnap.Subscribed == nil || !*fallbackSnap.Subscribed {
		t.Fatalf("expected fallback snapshot to preserve subscribed=true")
	}

	// 5. Close connections and verify client count drops to 0.
	_ = deltaConn.Close(websocket.StatusNormalClosure, "done")
	_ = legacyConn.Close(websocket.StatusNormalClosure, "done")
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if gw.GetClientCount() == 0 {
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if got := gw.GetClientCount(); got != 0 {
		t.Fatalf("expected GetClientCount() == 0 after disconnect, got %d", got)
	}
}

func TestGatewayRegionalDeclutterAndCap450(t *testing.T) {
	st := store.NewSpatialStore(120_000)
	now := time.Now().UnixMilli()
	var batch []models.VehicleRecord
	for i := 0; i < 250; i++ {
		id := "tr-" + string(rune('a'+i/26)) + string(rune('a'+i%26))
		batch = append(batch, makeTestVehicle(id, models.VehicleTrain, 45.0+float64(i)*0.001, 7.6, now))
	}
	for i := 0; i < 250; i++ {
		id := "bs-" + string(rune('a'+i/26)) + string(rune('a'+i%26))
		v := makeTestVehicle(id, models.VehicleBus, 45.0+float64(i)*0.001, 7.6, now)
		ld := true
		v.Meta.IsLongDistance = &ld
		batch = append(batch, v)
	}
	for i := 0; i < 250; i++ {
		id := "tm-" + string(rune('a'+i/26)) + string(rune('a'+i%26))
		batch = append(batch, makeTestVehicle(id, models.VehicleTram, 45.0+float64(i)*0.001, 7.6, now))
	}
	batch = append(batch, makeTestVehicle("ac-1", models.VehicleAircraft, 45.1, 7.7, now))
	st.UpsertBatch(batch)

	gw := NewGateway(st, 5000)
	srv := httptest.NewServer(gw)
	defer srv.Close()

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	conn, _, err := websocket.Dial(ctx, "ws"+srv.URL[len("http"):]+"/ws", nil)
	if err != nil {
		t.Fatalf("dial ws: %v", err)
	}
	conn.SetReadLimit(1 << 20)
	defer conn.CloseNow()

	_ = readFrame(t, conn, 2*time.Second)

	// Regional dot zoom (between 22km and 1800km): macroTypes (220) + long-distance bus (80) + urban (180) = 480 -> capped at 450.
	altReg := 100_000.0
	sendSubscribe(t, conn, models.ClientSubscribeMessage{
		Type:     "subscribe",
		BBox:     models.BoundingBox{MinLat: 44.0, MaxLat: 46.0, MinLon: 7.0, MaxLon: 8.5},
		Altitude: &altReg,
		Filters:  []models.VehicleType{models.VehicleTrain, models.VehicleBus, models.VehicleTram, models.VehicleAircraft},
	})
	regSnap := readUntil(t, conn, 2*time.Second, func(f wsFrame) bool {
		return f.Type == "snapshot" && f.Subscribed != nil && *f.Subscribed
	})
	if len(regSnap.Vehicles) > maxSnapshotVehicles {
		t.Fatalf("expected snapshot vehicles <= %d, got %d", maxSnapshotVehicles, len(regSnap.Vehicles))
	}
	if len(regSnap.Vehicles) != maxSnapshotVehicles {
		t.Fatalf("expected capped snapshot of %d vehicles, got %d", maxSnapshotVehicles, len(regSnap.Vehicles))
	}

	// Continental declutter (>1800km) keeps only aircraft when macro filter present.
	altCont := 2_500_000.0
	sendSubscribe(t, conn, models.ClientSubscribeMessage{
		Type:     "subscribe",
		BBox:     models.BoundingBox{MinLat: 44.0, MaxLat: 46.0, MinLon: 7.0, MaxLon: 8.5},
		Altitude: &altCont,
		Filters:  []models.VehicleType{models.VehicleTrain, models.VehicleBus, models.VehicleAircraft},
	})
	contSnap := readUntil(t, conn, 2*time.Second, func(f wsFrame) bool {
		return f.Type == "snapshot" && len(f.Vehicles) == 1
	})
	if contSnap.Vehicles[0].Type != models.VehicleAircraft {
		t.Fatalf("expected only aircraft in continental declutter, got %+v", contSnap.Vehicles)
	}
}

