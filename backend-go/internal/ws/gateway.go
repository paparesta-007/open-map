package ws

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/store"
)

const (
	mediumViewUrbanAltitudeM = 22_000.0
	highViewRailAltitudeM    = 1_800_000.0
	defaultClientAltitudeM   = 4_000_000.0
	maxSnapshotVehicles      = 450
	heartbeatIntervalMs      = 25_000
	defaultBroadcastMs       = 2_000
	wsWriteTimeout           = 5 * time.Second
	wsReadLimitBytes         = 64 * 1024
)

var defaultBBox = models.BoundingBox{
	MinLat: -85,
	MaxLat: 85,
	MinLon: -180,
	MaxLon: 180,
}

var defaultFilters = []models.VehicleType{
	models.VehicleTrain,
	models.VehicleMetro,
	models.VehicleTram,
	models.VehicleBus,
}

var validVehicleTypes = map[models.VehicleType]struct{}{
	models.VehicleAircraft: {},
	models.VehicleShip:     {},
	models.VehicleTrain:    {},
	models.VehicleMetro:    {},
	models.VehicleTram:     {},
	models.VehicleBus:      {},
}

// ViewportFocusTypes indicates which global modes the client viewport is requesting.
type ViewportFocusTypes struct {
	Aircraft bool
	Ship     bool
}

// FocusPoint describes a centered viewport region for active aircraft/ship polling.
type FocusPoint struct {
	Lat      float64
	Lon      float64
	RadiusNm float64
}

// FocusListener is invoked when a client subscribes at zoom levels interested in aircraft/ships.
type FocusListener func(lat, lon float64, activeTypes ViewportFocusTypes)

// BBoxListener is invoked when a client subscribes at local zoom (<120km altitude).
type BBoxListener func(bbox models.BoundingBox, altitude float64)

type clientSession struct {
	conn *websocket.Conn

	stateMu             sync.RWMutex
	bbox                models.BoundingBox
	altitude            float64
	filters             []models.VehicleType
	search              string
	hasSubscribed       bool
	clientSupportsDelta bool

	sendMu           sync.Mutex
	lastVehiclesByID map[string]string
	lastSnapshotSig  string
	lastSentAt       int64
}

type rawSubscribeBBox struct {
	MinLat *float64 `json:"minLat"`
	MaxLat *float64 `json:"maxLat"`
	MinLon *float64 `json:"minLon"`
	MaxLon *float64 `json:"maxLon"`
}

type rawSubscribeMessage struct {
	Type     string               `json:"type"`
	BBox     *rawSubscribeBBox    `json:"bbox"`
	Altitude *float64             `json:"altitude"`
	Filters  []models.VehicleType `json:"filters"`
	Search   *string              `json:"search"`
	Delta    *bool                `json:"delta"`
}

// Gateway streams filtered vehicle snapshots and deltas over WebSocket (/ws).
type Gateway struct {
	store             *store.SpatialStore
	broadcastInterval time.Duration

	mu              sync.RWMutex
	clients         map[*clientSession]struct{}
	onViewportFocus FocusListener
	onViewportBBox  BBoxListener
	running         bool
	stopCh          chan struct{}
}

// NewGateway creates a WebSocket client gateway backed by the shared SpatialStore.
func NewGateway(st *store.SpatialStore, broadcastIntervalMs int64) *Gateway {
	if broadcastIntervalMs <= 0 {
		broadcastIntervalMs = defaultBroadcastMs
	}
	return &Gateway{
		store:             st,
		broadcastInterval: time.Duration(broadcastIntervalMs) * time.Millisecond,
		clients:           make(map[*clientSession]struct{}),
	}
}

// SetViewportFocusListener sets the callback triggered when a client viewport wants aircraft/ship updates.
func (g *Gateway) SetViewportFocusListener(listener FocusListener) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.onViewportFocus = listener
}

// SetViewportBBoxListener sets the callback triggered when a client zooms into a local bbox (<120km altitude).
func (g *Gateway) SetViewportBBoxListener(listener BBoxListener) {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.onViewportBBox = listener
}

// Start begins periodic snapshot/delta broadcasting to all connected WebSocket clients.
func (g *Gateway) Start() {
	g.mu.Lock()
	if g.running {
		g.mu.Unlock()
		return
	}
	g.running = true
	stopCh := make(chan struct{})
	g.stopCh = stopCh
	interval := g.broadcastInterval
	g.mu.Unlock()

	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				g.broadcastAll()
			case <-stopCh:
				return
			}
		}
	}()
}

// Stop halts periodic broadcasts and closes all active client WebSocket connections.
func (g *Gateway) Stop() {
	g.mu.Lock()
	if g.running && g.stopCh != nil {
		close(g.stopCh)
		g.stopCh = nil
		g.running = false
	}
	sessions := make([]*clientSession, 0, len(g.clients))
	for s := range g.clients {
		sessions = append(sessions, s)
	}
	g.clients = make(map[*clientSession]struct{})
	g.mu.Unlock()

	for _, s := range sessions {
		_ = s.conn.Close(websocket.StatusGoingAway, "server shutting down")
	}
}

// GetClientCount returns the number of currently connected WebSocket sessions.
func (g *Gateway) GetClientCount() int {
	g.mu.RLock()
	defer g.mu.RUnlock()
	return len(g.clients)
}

// GetActiveViewports returns bounding boxes of all currently subscribed WebSocket sessions.
func (g *Gateway) GetActiveViewports() []models.BoundingBox {
	g.mu.RLock()
	sessions := make([]*clientSession, 0, len(g.clients))
	for s := range g.clients {
		sessions = append(sessions, s)
	}
	g.mu.RUnlock()

	boxes := make([]models.BoundingBox, 0, len(sessions))
	for _, s := range sessions {
		s.stateMu.RLock()
		if s.hasSubscribed {
			boxes = append(boxes, s.bbox)
		}
		s.stateMu.RUnlock()
	}
	return boxes
}

// HasActiveSubscribersFor reports whether any connected session includes the given vehicle type filter.
func (g *Gateway) HasActiveSubscribersFor(t models.VehicleType) bool {
	g.mu.RLock()
	sessions := make([]*clientSession, 0, len(g.clients))
	for s := range g.clients {
		sessions = append(sessions, s)
	}
	g.mu.RUnlock()

	for _, s := range sessions {
		s.stateMu.RLock()
		has := containsVehicleType(s.filters, t)
		s.stateMu.RUnlock()
		if has {
			return true
		}
	}
	return false
}

// GetActiveFocusPoints returns centered 250 NM hub points for sessions subscribed to the given mode.
func (g *Gateway) GetActiveFocusPoints(t models.VehicleType) []FocusPoint {
	if t == "" {
		t = models.VehicleAircraft
	}
	g.mu.RLock()
	sessions := make([]*clientSession, 0, len(g.clients))
	for s := range g.clients {
		sessions = append(sessions, s)
	}
	g.mu.RUnlock()

	points := make([]FocusPoint, 0, len(sessions))
	for _, s := range sessions {
		s.stateMu.RLock()
		ok := containsVehicleType(s.filters, t) && s.altitude <= defaultClientAltitudeM
		bbox := s.bbox
		s.stateMu.RUnlock()
		if !ok {
			continue
		}
		lat, lon := computeBBoxCenter(bbox)
		points = append(points, FocusPoint{Lat: lat, Lon: lon, RadiusNm: 250})
	}
	return points
}

// ServeHTTP upgrades incoming HTTP requests to WebSocket sessions and runs the read loop until disconnect.
func (g *Gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	conn, err := websocket.Accept(w, r, &websocket.AcceptOptions{
		InsecureSkipVerify:   true,
		CompressionMode:      websocket.CompressionContextTakeover,
		CompressionThreshold: 1024,
	})
	if err != nil {
		return
	}
	conn.SetReadLimit(wsReadLimitBytes)

	filtersCopy := make([]models.VehicleType, len(defaultFilters))
	copy(filtersCopy, defaultFilters)

	session := &clientSession{
		conn:     conn,
		bbox:     defaultBBox,
		altitude: defaultClientAltitudeM,
		filters:  filtersCopy,
	}

	g.mu.Lock()
	g.clients[session] = struct{}{}
	g.mu.Unlock()

	defer g.removeSession(session)

	// Send initial snapshot immediately upon connection (subscribed: false).
	g.sendSnapshot(session)

	ctx := r.Context()
	for {
		_, payload, readErr := conn.Read(ctx)
		if readErr != nil {
			return
		}
		g.handleMessage(session, payload)
	}
}

func (g *Gateway) removeSession(session *clientSession) {
	g.mu.Lock()
	delete(g.clients, session)
	g.mu.Unlock()
	_ = session.conn.CloseNow()
}

func (g *Gateway) handleMessage(session *clientSession, payload []byte) {
	var msg rawSubscribeMessage
	if err := json.Unmarshal(payload, &msg); err != nil {
		return
	}
	if msg.Type != "subscribe" || msg.BBox == nil {
		return
	}

	newBBox := defaultBBox
	if msg.BBox.MinLat != nil && geo.IsFinite(*msg.BBox.MinLat) {
		newBBox.MinLat = *msg.BBox.MinLat
	}
	if msg.BBox.MaxLat != nil && geo.IsFinite(*msg.BBox.MaxLat) {
		newBBox.MaxLat = *msg.BBox.MaxLat
	}
	if msg.BBox.MinLon != nil && geo.IsFinite(*msg.BBox.MinLon) {
		newBBox.MinLon = *msg.BBox.MinLon
	}
	if msg.BBox.MaxLon != nil && geo.IsFinite(*msg.BBox.MaxLon) {
		newBBox.MaxLon = *msg.BBox.MaxLon
	}

	var deltaChanged bool
	var firstSub bool

	session.stateMu.Lock()
	firstSub = !session.hasSubscribed
	session.hasSubscribed = true
	if msg.Delta != nil {
		if *msg.Delta != session.clientSupportsDelta {
			deltaChanged = true
		}
		session.clientSupportsDelta = *msg.Delta
	}
	session.bbox = newBBox
	if msg.Altitude != nil && geo.IsFinite(*msg.Altitude) {
		session.altitude = *msg.Altitude
	}
	if msg.Filters != nil {
		filtered := make([]models.VehicleType, 0, len(msg.Filters))
		for _, ft := range msg.Filters {
			if _, ok := validVehicleTypes[ft]; ok {
				filtered = append(filtered, ft)
			}
		}
		session.filters = filtered
	}
	if msg.Search != nil {
		session.search = *msg.Search
	} else {
		session.search = ""
	}
	altitude := session.altitude
	wantsAircraft := containsVehicleType(session.filters, models.VehicleAircraft)
	wantsShip := containsVehicleType(session.filters, models.VehicleShip)
	session.stateMu.Unlock()

	if firstSub || deltaChanged {
		session.sendMu.Lock()
		session.lastVehiclesByID = nil
		session.lastSnapshotSig = ""
		session.sendMu.Unlock()
	} else {
		session.sendMu.Lock()
		session.lastSnapshotSig = ""
		session.sendMu.Unlock()
	}

	g.mu.RLock()
	focusListener := g.onViewportFocus
	bboxListener := g.onViewportBBox
	g.mu.RUnlock()

	if focusListener != nil && altitude < 3_500_000 && (wantsAircraft || wantsShip) {
		lat, lon := computeBBoxCenter(newBBox)
		focusListener(lat, lon, ViewportFocusTypes{Aircraft: wantsAircraft, Ship: wantsShip})
	}
	if bboxListener != nil && altitude < 120_000 {
		bboxListener(newBBox, altitude)
	}

	g.sendSnapshot(session)
}

func (g *Gateway) broadcastAll() {
	g.mu.RLock()
	sessions := make([]*clientSession, 0, len(g.clients))
	for s := range g.clients {
		sessions = append(sessions, s)
	}
	g.mu.RUnlock()

	for _, s := range sessions {
		g.sendSnapshot(s)
	}
}

func (g *Gateway) sendSnapshot(session *clientSession) {
	session.stateMu.RLock()
	bbox := session.bbox
	altitude := session.altitude
	filters := make([]models.VehicleType, len(session.filters))
	copy(filters, session.filters)
	search := session.search
	hasSubscribed := session.hasSubscribed
	supportsDelta := session.clientSupportsDelta
	session.stateMu.RUnlock()

	maxResults := maxResultsForAltitude(altitude)
	shouldDeclutter := hasSubscribed && strings.TrimSpace(search) == ""
	hasMacroFilter := containsVehicleType(filters, models.VehicleAircraft) || containsVehicleType(filters, models.VehicleTrain)
	isRegionalDotZoom := shouldDeclutter && altitude > mediumViewUrbanAltitudeM && altitude <= highViewRailAltitudeM && hasMacroFilter
	isContinentalDeclutter := shouldDeclutter && altitude > highViewRailAltitudeM && hasMacroFilter

	effectiveFilters := filters
	if isContinentalDeclutter {
		effectiveFilters = make([]models.VehicleType, 0, len(filters))
		for _, t := range filters {
			if t == models.VehicleAircraft {
				effectiveFilters = append(effectiveFilters, t)
			}
		}
	}

	vehicles := make([]models.VehicleRecord, 0)
	if len(effectiveFilters) > 0 {
		if isRegionalDotZoom {
			macroTypes := make([]models.VehicleType, 0, 2)
			urbanDotTypes := make([]models.VehicleType, 0, 4)
			for _, t := range effectiveFilters {
				switch t {
				case models.VehicleAircraft, models.VehicleTrain:
					macroTypes = append(macroTypes, t)
				case models.VehicleBus, models.VehicleTram, models.VehicleMetro, models.VehicleShip:
					urbanDotTypes = append(urbanDotTypes, t)
				}
			}

			seen := make(map[string]struct{}, maxResults)
			pushUnique := func(list []models.VehicleRecord) {
				for _, v := range list {
					if len(vehicles) >= maxSnapshotVehicles {
						return
					}
					if _, ok := seen[v.ID]; !ok {
						seen[v.ID] = struct{}{}
						vehicles = append(vehicles, v)
					}
				}
			}

			if len(macroTypes) > 0 {
				pushUnique(g.store.QueryBBox(bbox, macroTypes, maxResults, search, false))
			}
			if containsVehicleType(effectiveFilters, models.VehicleBus) {
				busCap := maxResults
				if busCap > 80 {
					busCap = 80
				}
				pushUnique(g.store.QueryBBox(bbox, []models.VehicleType{models.VehicleBus}, busCap, search, true))
			}
			if len(urbanDotTypes) > 0 {
				pushUnique(g.store.QueryBBox(bbox, urbanDotTypes, 180, search, false))
			}
		} else {
			vehicles = g.store.QueryBBox(bbox, effectiveFilters, maxResults, search, false)
		}
	}

	if vehicles == nil {
		vehicles = make([]models.VehicleRecord, 0)
	}
	if len(vehicles) > maxSnapshotVehicles {
		vehicles = vehicles[:maxSnapshotVehicles]
	}

	now := time.Now().UnixMilli()

	session.sendMu.Lock()
	defer session.sendMu.Unlock()

	if supportsDelta {
		nextFingerprints := make(map[string]string, len(vehicles))
		upserted := make([]models.VehicleRecord, 0)
		prevMap := session.lastVehiclesByID

		for i := range vehicles {
			v := &vehicles[i]
			fp := vehicleFingerprint(v)
			nextFingerprints[v.ID] = fp
			if prevMap != nil {
				if prevFP, ok := prevMap[v.ID]; !ok || prevFP != fp {
					upserted = append(upserted, *v)
				}
			}
		}

		if prevMap == nil {
			session.lastVehiclesByID = nextFingerprints
			session.lastSentAt = now
			g.writeJSON(session, models.WsSnapshotMessage{
				Type:       "snapshot",
				Timestamp:  now,
				Subscribed: hasSubscribed,
				Stats:      g.store.GetStats(),
				Vehicles:   vehicles,
			})
			return
		}

		removed := make([]string, 0)
		for prevID := range prevMap {
			if _, ok := nextFingerprints[prevID]; !ok {
				removed = append(removed, prevID)
			}
		}

		if len(upserted) == 0 && len(removed) == 0 && session.lastSentAt > 0 && now-session.lastSentAt < heartbeatIntervalMs {
			return
		}

		session.lastVehiclesByID = nextFingerprints
		session.lastSentAt = now

		// Fall back to clean snapshot when >80% of visible state changed (e.g. city jump).
		threshold := math.Max(20, float64(len(vehicles))*0.8)
		if float64(len(upserted)+len(removed)) > threshold {
			g.writeJSON(session, models.WsSnapshotMessage{
				Type:       "snapshot",
				Timestamp:  now,
				Subscribed: hasSubscribed,
				Stats:      g.store.GetStats(),
				Vehicles:   vehicles,
			})
			return
		}

		g.writeJSON(session, models.WsDeltaMessage{
			Type:      "delta",
			Timestamp: now,
			Stats:     g.store.GetStats(),
			Upserted:  upserted,
			Removed:   removed,
		})
		return
	}

	// Legacy snapshot-only client path.
	var sb strings.Builder
	sb.Grow(16 + len(vehicles)*40)
	fmt.Fprintf(&sb, "%d|", len(vehicles))
	for i := range vehicles {
		v := &vehicles[i]
		fmt.Fprintf(&sb, "%s:%d:%d,%d;", v.ID, v.UpdatedAt, int64(math.Round(v.Lat*1e4)), int64(math.Round(v.Lon*1e4)))
	}
	sig := sb.String()

	if session.lastSnapshotSig == sig && session.lastSentAt > 0 && now-session.lastSentAt < heartbeatIntervalMs {
		return
	}
	session.lastSnapshotSig = sig
	session.lastSentAt = now

	g.writeJSON(session, models.WsSnapshotMessage{
		Type:       "snapshot",
		Timestamp:  now,
		Subscribed: hasSubscribed,
		Stats:      g.store.GetStats(),
		Vehicles:   vehicles,
	})
}

func (g *Gateway) writeJSON(session *clientSession, msg any) {
	data, err := json.Marshal(msg)
	if err != nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), wsWriteTimeout)
	defer cancel()
	if err := session.conn.Write(ctx, websocket.MessageText, data); err != nil {
		g.removeSession(session)
	}
}

func maxResultsForAltitude(altitude float64) int {
	switch {
	case altitude < 6_000:
		return 380
	case altitude < 14_000:
		return 320
	case altitude < 22_000:
		return 280
	case altitude < 180_000:
		return 220
	case altitude < 700_000:
		return 180
	default:
		return 120
	}
}

func vehicleFingerprint(v *models.VehicleRecord) string {
	return fmt.Sprintf(
		"%d|%d|%d|%d|%d|%s",
		v.UpdatedAt,
		int64(math.Round(v.Lat*1e5)),
		int64(math.Round(v.Lon*1e5)),
		int64(math.Round(v.Heading)),
		int64(math.Round(v.Speed)),
		v.Callsign,
	)
}

func containsVehicleType(list []models.VehicleType, target models.VehicleType) bool {
	for _, t := range list {
		if t == target {
			return true
		}
	}
	return false
}

func computeBBoxCenter(b models.BoundingBox) (float64, float64) {
	lat := (b.MinLat + b.MaxLat) / 2.0
	var lon float64
	if b.MinLon <= b.MaxLon {
		lon = (b.MinLon + b.MaxLon) / 2.0
	} else {
		lon = math.Mod((b.MinLon+(b.MaxLon+360.0))/2.0+180.0, 360.0) - 180.0
	}
	return lat, lon
}
