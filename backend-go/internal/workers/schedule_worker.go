package workers

import (
	"archive/zip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math"
	"net/http"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
	_ "time/tzdata"

	"github.com/MobilityData/gtfs-realtime-bindings/golang/gtfs"
	"google.golang.org/protobuf/proto"

	"livetracking-backend/internal/config"
	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/parsers"
	"livetracking-backend/internal/store"
)

// LiveRouteProviderFunc resolves a live vehicle's full route details.
type LiveRouteProviderFunc func(vehicle models.VehicleRecord, trail []models.CoordPair) *models.VehicleRouteDetails

// ScheduledStopProviderFunc resolves scheduled arrivals at a stop.
type ScheduledStopProviderFunc func(stopID string, feedID string, nowMs int64) []models.StopArrivalInfo

// ScheduledTripProviderFunc resolves stop times for a scheduled trip.
type ScheduledTripProviderFunc func(tripID string) []ScheduledTripStopTime

// ScheduledTripStopTime represents a single scheduled stop time in a trip.
type ScheduledTripStopTime struct {
	StopID     string
	Sequence   int
	ArrivalSec *int
}

// GtfsRouteMeta holds lightweight static route metadata.
type GtfsRouteMeta struct {
	ShortName  string
	LongName   string
	RouteType  *int
	RouteColor string
}

// GtfsStopMeta holds lightweight static stop metadata.
type GtfsStopMeta struct {
	Name          string
	Code          string
	Desc          string
	Lat           float64
	Lon           float64
	LocationType  *int
	ParentStation string
	PlatformCode  string
	LevelID       string
}

// GtfsTripMeta holds lightweight static trip metadata.
type GtfsTripMeta struct {
	RouteID     string
	Headsign    string
	ShapeID     string
	DirectionID int
	ServiceID   string
}

// GtfsCalendarEntry stores GTFS calendar.txt day-of-week masks.
type GtfsCalendarEntry struct {
	Days      [7]bool // Mon..Sun
	StartDate string
	EndDate   string
}

// GtfsCalendarDateEntry stores GTFS calendar_dates.txt exceptions.
type GtfsCalendarDateEntry struct {
	Date          string
	ExceptionType int
}

// CompactGtfsIndex stores compact in-memory static GTFS tables used by ScheduleWorker.
type CompactGtfsIndex struct {
	Routes             map[string]GtfsRouteMeta
	Stops              map[string]GtfsStopMeta
	Trips              map[string]GtfsTripMeta
	RouteFallbackTrips map[string]GtfsTripMeta
	Shapes             map[string][]float32 // interleaved [lat0, lon0, lat1, lon1, ...]
	AgencyTimezone     string
	Calendar           map[string]GtfsCalendarEntry
	CalendarDates      map[string][]GtfsCalendarDateEntry
	HasMetroRoutes     bool
	CreatedAt          int64
}

// ScheduleSynthesizer decouples ScheduleWorker from internal/services/route so workers compiles standalone.
type ScheduleSynthesizer interface {
	RegisterLiveRouteProvider(sourceID string, provider LiveRouteProviderFunc)
	RegisterScheduledStopProvider(sourceID string, provider ScheduledStopProviderFunc)
	RegisterScheduledTripProvider(sourceID string, provider ScheduledTripProviderFunc)
	RegisterFeeds(feeds []*config.TransitFeedConfig)
	SeedStaticIndex(feedID string, index *CompactGtfsIndex)
	RegisterStopTypeOverrides(feedID string, overrides map[string]models.VehicleType)
}

// ZonedClock represents agency-local calendar date, weekday index (0=Mon..6=Sun), and midnight epoch ms.
type ZonedClock struct {
	YYYYMMDD                 string
	WeekdayIdx               int
	MidnightEpochMs          int64
	YesterdayMidnightEpochMs int64
	SecOfDay                 int
}

type compactScheduledTrip struct {
	tripID       string
	routeID      string
	shortName    string
	vehicleType  models.VehicleType
	priorityRank int
	callsign     string
	headsign     string
	shapeID      string
	startSec     int
	endSec       int
	stopIDs      []string
	stopSecs     []int32
}

type scheduledRtUpdate struct {
	delaySec    *int
	isCancelled bool
}

type stopArrivalRef struct {
	tripIdx int
	sec     int
}

type loadedScheduleFeed struct {
	cfg          *config.TransitFeedConfig
	idx          *CompactGtfsIndex
	trips        []compactScheduledTrip
	tripsByID    map[string]*compactScheduledTrip
	stopArrivals map[string][]stopArrivalRef

	rtMu      sync.RWMutex
	rtUpdates map[string]scheduledRtUpdate
}

type tflStationMeta struct {
	id   string
	name string
	lat  float64
	lon  float64
}

type tflPrediction struct {
	VehicleID       string   `json:"vehicleId"`
	NaptanID        string   `json:"naptanId"`
	StationName     string   `json:"stationName"`
	LineID          string   `json:"lineId"`
	LineName        string   `json:"lineName"`
	Towards         string   `json:"towards"`
	DestinationName string   `json:"destinationName"`
	TimeToStation   *float64 `json:"timeToStation"`
}

type tflTrackedRoute struct {
	stops       []models.RouteStopInfo
	destination string
	lineName    string
}

var (
	hexColor6Re         = regexp.MustCompile(`^[0-9A-Fa-f]{6}$`)
	digits3To6Re        = regexp.MustCompile(`^\d{3,6}$`)
	digits3To5Re        = regexp.MustCompile(`^\d{3,5}$`)
	digits3To5PrefixRe  = regexp.MustCompile(`^\d{3,5}`)
	trailingURe         = regexp.MustCompile(`(?i)U$`)
	tflStationSuffixRe  = regexp.MustCompile(`(?i)\s+Underground Station$`)
	sncfOuigoRe         = regexp.MustCompile(`(?i)OCEOUIGO`)
	sncfTgvInouiRe      = regexp.MustCompile(`(?i)OCETGV\s*INOUI`)
	sncfLyriaRe         = regexp.MustCompile(`(?i)OCELyria`)
	sncfIceRe           = regexp.MustCompile(`(?i)OCEICE`)
	sncfIcnRe           = regexp.MustCompile(`(?i)OCEINTERCITES\s+de\s+nuit`)
	sncfIcRe            = regexp.MustCompile(`(?i)OCEINTERCITES`)
	sncfTramTrainRe     = regexp.MustCompile(`(?i)OCETramTrain`)
	sncfCarRe           = regexp.MustCompile(`(?i)OCECar\b`)
	dbIcePrefixRe       = regexp.MustCompile(`(?i)^(ICE|ECE)\b`)
	sncbIcPrefixRe      = regexp.MustCompile(`(?i)^IC\b`)
)

var dayColumnNames = [7]string{
	"monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
}

var scheduleModePriority = map[models.VehicleType]int{
	models.VehicleMetro:    0,
	models.VehicleTram:     1,
	models.VehicleTrain:    2,
	models.VehicleBus:      3,
	models.VehicleShip:     4,
	models.VehicleAircraft: 5,
}

// ScheduleOptions configures ScheduleWorker feed overrides and HTTP transport.
type ScheduleOptions struct {
	ScheduleFeeds []*config.TransitFeedConfig
	TfLFeeds      []*config.TransitFeedConfig
	HTTPClient    *http.Client
	TfLBaseURL    string
}

// ScheduleWorker synthesizes live vehicle positions from static GTFS schedules + optional GTFS-RT TripUpdates + TfL arrivals.
type ScheduleWorker struct {
	store           *store.SpatialStore
	synthesizer     ScheduleSynthesizer
	scheduleConfigs []*config.TransitFeedConfig
	tflConfigs      []*config.TransitFeedConfig
	httpClient      *http.Client
	tflBaseURL      string

	mu                      sync.RWMutex
	scheduleFeeds           []*loadedScheduleFeed
	scheduledTripsByVehicle map[string]struct {
		feed *loadedScheduleFeed
		trip *compactScheduledTrip
	}
	tflStations          map[string]tflStationMeta
	tflRoutesByVehicleID map[string]tflTrackedRoute
	tflStationsLoaded    bool

	pollMu       sync.Mutex
	isPollingTfL bool
	isPollingRT  bool

	lifecycleMu sync.Mutex
	running     bool
	stopped     bool
	stopCh      chan struct{}
	cancelFn    context.CancelFunc
}

// NewScheduleWorker constructs a ScheduleWorker and registers its live/stop/trip providers on synthesizer.
func NewScheduleWorker(
	st *store.SpatialStore,
	synthesizer ScheduleSynthesizer,
	opts *ScheduleOptions,
) *ScheduleWorker {
	var o ScheduleOptions
	if opts != nil {
		o = *opts
	}
	client := o.HTTPClient
	if client == nil {
		client = &http.Client{
			Transport: &http.Transport{
				MaxIdleConns:        32,
				MaxIdleConnsPerHost: 8,
				IdleConnTimeout:     60 * time.Second,
			},
		}
	}

	tflBase := strings.TrimRight(o.TfLBaseURL, "/")
	if tflBase == "" {
		tflBase = "https://api.tfl.gov.uk"
	}

	var baseSchedule []*config.TransitFeedConfig
	var baseTfL []*config.TransitFeedConfig
	if o.ScheduleFeeds != nil || o.TfLFeeds != nil {
		baseSchedule = o.ScheduleFeeds
		baseTfL = o.TfLFeeds
	} else {
		if reg, err := config.LoadFeedRegistry(""); err == nil {
			baseSchedule = reg.ScheduleFeeds
			if os.Getenv("ENABLE_TFL_WORKER") != "false" {
				baseTfL = reg.TfLFeeds
			}
		}
	}

	var scheduleConfigs []*config.TransitFeedConfig
	if rawAllow := strings.TrimSpace(os.Getenv("SCHEDULE_FEEDS_ALLOWLIST")); rawAllow != "" {
		allow := make(map[string]struct{})
		for _, tok := range strings.Split(rawAllow, ",") {
			if id := strings.TrimSpace(tok); id != "" {
				allow[id] = struct{}{}
			}
		}
		for _, f := range baseSchedule {
			if _, ok := allow[f.ID]; ok {
				scheduleConfigs = append(scheduleConfigs, f)
			}
		}
	} else {
		scheduleConfigs = append(scheduleConfigs, baseSchedule...)
	}

	tflConfigs := append([]*config.TransitFeedConfig(nil), baseTfL...)

	w := &ScheduleWorker{
		store:           st,
		synthesizer:     synthesizer,
		scheduleConfigs: scheduleConfigs,
		tflConfigs:      tflConfigs,
		httpClient:      client,
		tflBaseURL:      tflBase,
		scheduledTripsByVehicle: make(map[string]struct {
			feed *loadedScheduleFeed
			trip *compactScheduledTrip
		}),
		tflStations:          make(map[string]tflStationMeta),
		tflRoutesByVehicleID: make(map[string]tflTrackedRoute),
	}

	if synthesizer != nil {
		for _, tfl := range w.tflConfigs {
			synthesizer.RegisterLiveRouteProvider(tfl.ID, w.GetTflVehicleRoute)
		}
		for _, src := range w.scheduleConfigs {
			feedID := src.ID
			synthesizer.RegisterLiveRouteProvider(feedID, w.GetScheduledVehicleRoute)
			synthesizer.RegisterScheduledStopProvider(feedID, func(stopID, _ string, nowMs int64) []models.StopArrivalInfo {
				return w.GetScheduledStopArrivals(feedID, stopID, nowMs)
			})
			synthesizer.RegisterScheduledTripProvider(feedID, func(tripID string) []ScheduledTripStopTime {
				return w.GetScheduledTripStopTimes(feedID, tripID)
			})
			if src.Schedule != nil && src.Schedule.OverlayFeedID != "" {
				targetID := src.Schedule.OverlayFeedID
				synthesizer.RegisterScheduledStopProvider(targetID, func(stopID, _ string, nowMs int64) []models.StopArrivalInfo {
					return w.GetScheduledStopArrivals(feedID, stopID, nowMs)
				})
				synthesizer.RegisterScheduledTripProvider(targetID, func(tripID string) []ScheduledTripStopTime {
					return w.GetScheduledTripStopTimes(feedID, tripID)
				})
			}
		}
	}

	return w
}

func (w *ScheduleWorker) Start() {
	w.lifecycleMu.Lock()
	if w.running {
		w.lifecycleMu.Unlock()
		return
	}
	w.running = true
	w.stopped = false
	stopCh := make(chan struct{})
	w.stopCh = stopCh
	ctx, cancel := context.WithCancel(context.Background())
	w.cancelFn = cancel
	w.lifecycleMu.Unlock()

	names := make([]string, 0, len(w.scheduleConfigs)+len(w.tflConfigs))
	for _, s := range w.scheduleConfigs {
		names = append(names, s.ID)
	}
	for _, t := range w.tflConfigs {
		names = append(names, t.ID)
	}
	log.Printf("[ScheduleWorker] Avvio feed programmati & metro da JSON (%s)", strings.Join(names, ", "))

	if len(w.tflConfigs) > 0 {
		go func() {
			t := time.NewTimer(1200 * time.Millisecond)
			select {
			case <-t.C:
				if !w.isStopped() {
					w.InitTfL(ctx)
				}
			case <-stopCh:
				t.Stop()
				return
			}
			ticker := time.NewTicker(20 * time.Second)
			defer ticker.Stop()
			for {
				select {
				case <-ticker.C:
					w.PollTfLArrivals(ctx)
				case <-stopCh:
					return
				}
			}
		}()
	}

	go func() {
		t := time.NewTimer(600 * time.Millisecond)
		select {
		case <-t.C:
			if !w.isStopped() {
				w.initScheduleFeeds(ctx)
			}
		case <-stopCh:
			t.Stop()
			return
		}
	}()

	go func() {
		schedTicker := time.NewTicker(10 * time.Second)
		rtTicker := time.NewTicker(35 * time.Second)
		defer schedTicker.Stop()
		defer rtTicker.Stop()
		for {
			select {
			case <-schedTicker.C:
				w.EmitActiveScheduledVehicles(time.Now().UnixMilli())
			case <-rtTicker.C:
				w.PollScheduledRtUpdates(ctx)
			case <-stopCh:
				return
			}
		}
	}()
}

func (w *ScheduleWorker) Stop() {
	w.lifecycleMu.Lock()
	if !w.running {
		w.lifecycleMu.Unlock()
		return
	}
	w.running = false
	w.stopped = true
	if w.cancelFn != nil {
		w.cancelFn()
		w.cancelFn = nil
	}
	if w.stopCh != nil {
		close(w.stopCh)
		w.stopCh = nil
	}
	w.lifecycleMu.Unlock()

	w.mu.Lock()
	w.scheduledTripsByVehicle = make(map[string]struct {
		feed *loadedScheduleFeed
		trip *compactScheduledTrip
	})
	w.tflRoutesByVehicleID = make(map[string]tflTrackedRoute)
	w.mu.Unlock()
}

func (w *ScheduleWorker) isStopped() bool {
	w.lifecycleMu.Lock()
	defer w.lifecycleMu.Unlock()
	return w.stopped
}

// GetZonedClock resolves YYYYMMDD, Mon=0..Sun=6 weekday, midnight epoch ms, and seconds of day in the agency timezone.
func GetZonedClock(timeZone string, nowMs int64) ZonedClock {
	tz := strings.TrimSpace(timeZone)
	if tz == "" {
		tz = "Europe/Rome"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil {
		loc = time.FixedZone("UTC+1", 3600)
	}

	cur := time.UnixMilli(nowMs).In(loc)
	midnight := time.Date(cur.Year(), cur.Month(), cur.Day(), 0, 0, 0, 0, loc)
	yestMidnight := time.Date(cur.Year(), cur.Month(), cur.Day()-1, 0, 0, 0, 0, loc)

	midnightMs := midnight.UnixMilli()
	secOfDay := int(math.Max(0, math.Round(float64(nowMs-midnightMs)/1000.0)))

	return ZonedClock{
		YYYYMMDD:                 cur.Format("20060102"),
		WeekdayIdx:               (int(cur.Weekday()) + 6) % 7,
		MidnightEpochMs:          midnightMs,
		YesterdayMidnightEpochMs: yestMidnight.UnixMilli(),
		SecOfDay:                 secOfDay,
	}
}

func parseClockToSec(raw string) int {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) != 3 {
		return -1
	}
	h, err1 := strconv.Atoi(parts[0])
	m, err2 := strconv.Atoi(parts[1])
	s, err3 := strconv.Atoi(parts[2])
	if err1 != nil || err2 != nil || err3 != nil || h < 0 || m < 0 || s < 0 {
		return -1
	}
	return h*3600 + m*60 + s
}

func computeActiveServices(
	calendarTxt []byte,
	calendarDatesTxt []byte,
	yyyymmdd string,
	weekdayIdx int,
) map[string]struct{} {
	active := make(map[string]struct{})
	if weekdayIdx < 0 || weekdayIdx > 6 {
		weekdayIdx = 0
	}
	dayCol := dayColumnNames[weekdayIdx]

	forEachCSVRow(calendarTxt, func(h map[string]int, row []string) {
		sid := getCSVCol(h, row, "service_id")
		flag := getCSVCol(h, row, dayCol)
		start := getCSVCol(h, row, "start_date")
		end := getCSVCol(h, row, "end_date")
		if sid != "" && flag == "1" && start <= yyyymmdd && yyyymmdd <= end {
			active[sid] = struct{}{}
		}
	})

	forEachCSVRow(calendarDatesTxt, func(h map[string]int, row []string) {
		sid := getCSVCol(h, row, "service_id")
		date := getCSVCol(h, row, "date")
		exc := getCSVCol(h, row, "exception_type")
		if sid == "" || date != yyyymmdd {
			return
		}
		if exc == "1" {
			active[sid] = struct{}{}
		} else if exc == "2" {
			delete(active, sid)
		}
	})

	return active
}

// BuildCompactGtfsIndex parses core GTFS CSV byte slices into a compact in-memory index.
func BuildCompactGtfsIndex(files map[string][]byte) *CompactGtfsIndex {
	idx := &CompactGtfsIndex{
		Routes:             make(map[string]GtfsRouteMeta),
		Stops:              make(map[string]GtfsStopMeta),
		Trips:              make(map[string]GtfsTripMeta),
		RouteFallbackTrips: make(map[string]GtfsTripMeta),
		Shapes:             make(map[string][]float32),
		Calendar:           make(map[string]GtfsCalendarEntry),
		CalendarDates:      make(map[string][]GtfsCalendarDateEntry),
		CreatedAt:          time.Now().UnixMilli(),
	}

	forEachCSVRow(files["agency.txt"], func(h map[string]int, row []string) {
		if idx.AgencyTimezone != "" {
			return
		}
		if tz := getCSVCol(h, row, "agency_timezone"); tz != "" {
			idx.AgencyTimezone = tz
		}
	})

	forEachCSVRow(files["routes.txt"], func(h map[string]int, row []string) {
		id := getCSVCol(h, row, "route_id")
		if id == "" {
			return
		}
		var routeTypePtr *int
		if rawType := getCSVCol(h, row, "route_type"); rawType != "" {
			if n, err := strconv.Atoi(rawType); err == nil {
				routeTypePtr = &n
				if n == 1 || n == 401 || n == 402 {
					idx.HasMetroRoutes = true
				}
			}
		}
		rawColor := strings.TrimPrefix(getCSVCol(h, row, "route_color"), "#")
		routeColor := ""
		if hexColor6Re.MatchString(rawColor) {
			routeColor = "#" + rawColor
		}
		idx.Routes[id] = GtfsRouteMeta{
			ShortName:  getCSVCol(h, row, "route_short_name"),
			LongName:   getCSVCol(h, row, "route_long_name"),
			RouteType:  routeTypePtr,
			RouteColor: routeColor,
		}
	})

	forEachCSVRow(files["stops.txt"], func(h map[string]int, row []string) {
		id := getCSVCol(h, row, "stop_id")
		lat, err1 := strconv.ParseFloat(getCSVCol(h, row, "stop_lat"), 64)
		lon, err2 := strconv.ParseFloat(getCSVCol(h, row, "stop_lon"), 64)
		if id == "" || err1 != nil || err2 != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			return
		}
		name := getCSVCol(h, row, "stop_name")
		if name == "" {
			name = id
		}
		var locTypePtr *int
		if rawLoc := getCSVCol(h, row, "location_type"); rawLoc != "" {
			if n, err := strconv.Atoi(rawLoc); err == nil {
				locTypePtr = &n
			}
		}
		idx.Stops[id] = GtfsStopMeta{
			Name:          name,
			Code:          getCSVCol(h, row, "stop_code"),
			Desc:          getCSVCol(h, row, "stop_desc"),
			Lat:           lat,
			Lon:           lon,
			LocationType:  locTypePtr,
			ParentStation: getCSVCol(h, row, "parent_station"),
			PlatformCode:  getCSVCol(h, row, "platform_code"),
			LevelID:       getCSVCol(h, row, "level_id"),
		}
	})

	forEachCSVRow(files["trips.txt"], func(h map[string]int, row []string) {
		tripID := getCSVCol(h, row, "trip_id")
		routeID := getCSVCol(h, row, "route_id")
		if tripID == "" || routeID == "" {
			return
		}
		dirID, _ := strconv.Atoi(getCSVCol(h, row, "direction_id"))
		meta := GtfsTripMeta{
			RouteID:     routeID,
			Headsign:    getCSVCol(h, row, "trip_headsign"),
			ShapeID:     getCSVCol(h, row, "shape_id"),
			DirectionID: dirID,
			ServiceID:   getCSVCol(h, row, "service_id"),
		}
		idx.Trips[tripID] = meta

		dirKey := fmt.Sprintf("%s:%d", routeID, dirID)
		if existing, ok := idx.RouteFallbackTrips[dirKey]; !ok || (existing.ShapeID == "" && meta.ShapeID != "") {
			idx.RouteFallbackTrips[dirKey] = meta
		}
		if existing, ok := idx.RouteFallbackTrips[routeID]; !ok || (existing.ShapeID == "" && meta.ShapeID != "") {
			idx.RouteFallbackTrips[routeID] = meta
		}
		if rMeta, ok := idx.Routes[routeID]; ok {
			shortUpper := strings.ToUpper(strings.TrimSpace(rMeta.ShortName))
			if shortUpper != "" {
				sDirKey := fmt.Sprintf("sn:%s:%d", shortUpper, dirID)
				if existing, ok := idx.RouteFallbackTrips[sDirKey]; !ok || (existing.ShapeID == "" && meta.ShapeID != "") {
					idx.RouteFallbackTrips[sDirKey] = meta
				}
				sKey := "sn:" + shortUpper
				if existing, ok := idx.RouteFallbackTrips[sKey]; !ok || (existing.ShapeID == "" && meta.ShapeID != "") {
					idx.RouteFallbackTrips[sKey] = meta
				}
			}
		}
	})

	type shapePt struct {
		seq int
		lat float64
		lon float64
	}
	rawShapes := make(map[string][]shapePt)
	forEachCSVRow(files["shapes.txt"], func(h map[string]int, row []string) {
		shapeID := getCSVCol(h, row, "shape_id")
		if shapeID == "" {
			return
		}
		lat, err1 := strconv.ParseFloat(getCSVCol(h, row, "shape_pt_lat"), 64)
		lon, err2 := strconv.ParseFloat(getCSVCol(h, row, "shape_pt_lon"), 64)
		if err1 != nil || err2 != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			return
		}
		seq, _ := strconv.Atoi(getCSVCol(h, row, "shape_pt_sequence"))
		rawShapes[shapeID] = append(rawShapes[shapeID], shapePt{seq: seq, lat: lat, lon: lon})
	})

	const maxShapePts = 450
	for shapeID, pts := range rawShapes {
		sort.Slice(pts, func(i, j int) bool { return pts[i].seq < pts[j].seq })
		sampled := pts
		if len(pts) > maxShapePts {
			sampled = make([]shapePt, maxShapePts)
			for i := 0; i < maxShapePts; i++ {
				if i == maxShapePts-1 {
					sampled[i] = pts[len(pts)-1]
				} else {
					sampled[i] = pts[(i*len(pts))/maxShapePts]
				}
			}
		}
		flat := make([]float32, len(sampled)*2)
		for i, pt := range sampled {
			flat[i*2] = float32(pt.lat)
			flat[i*2+1] = float32(pt.lon)
		}
		idx.Shapes[shapeID] = flat
	}

	forEachCSVRow(files["calendar.txt"], func(h map[string]int, row []string) {
		sid := getCSVCol(h, row, "service_id")
		if sid == "" {
			return
		}
		var days [7]bool
		for i, col := range dayColumnNames {
			days[i] = getCSVCol(h, row, col) == "1"
		}
		idx.Calendar[sid] = GtfsCalendarEntry{
			Days:      days,
			StartDate: getCSVCol(h, row, "start_date"),
			EndDate:   getCSVCol(h, row, "end_date"),
		}
	})

	forEachCSVRow(files["calendar_dates.txt"], func(h map[string]int, row []string) {
		sid := getCSVCol(h, row, "service_id")
		date := getCSVCol(h, row, "date")
		if sid == "" || date == "" {
			return
		}
		ex, _ := strconv.Atoi(getCSVCol(h, row, "exception_type"))
		idx.CalendarDates[sid] = append(idx.CalendarDates[sid], GtfsCalendarDateEntry{
			Date:          date,
			ExceptionType: ex,
		})
	})

	return idx
}

func resolveScheduledRouteType(
	cfg *config.TransitFeedConfig,
	routeID string,
	shortName string,
	routeTypeStr string,
) (models.VehicleType, string, bool) {
	var gtfsTypePtr *int
	if strings.TrimSpace(routeTypeStr) != "" {
		if n, err := strconv.Atoi(strings.TrimSpace(routeTypeStr)); err == nil {
			gtfsTypePtr = &n
		}
	}
	mode := "full"
	if cfg.Schedule != nil && cfg.Schedule.Mode != "" {
		mode = cfg.Schedule.Mode
	}

	if cfg.Classifier != nil {
		label := shortName
		if label == "" {
			label = routeID
		}
		res := cfg.Classifier.Classify(label, "", gtfsTypePtr)
		cleanRoute := res.CleanRoute
		if cleanRoute == "" {
			cleanRoute = shortName
		}
		if mode == "metro-only" {
			if res.Type == models.VehicleMetro {
				return models.VehicleMetro, cleanRoute, true
			}
			return "", "", false
		}
		return res.Type, cleanRoute, true
	}

	if mapped, ok := config.MapGTFSRouteType(gtfsTypePtr); ok {
		if mode == "metro-only" && mapped != models.VehicleMetro {
			return "", "", false
		}
		return mapped, shortName, true
	}
	if mode == "metro-only" {
		return "", "", false
	}
	return models.VehicleBus, shortName, true
}

func enrichScheduledTripIdentity(
	feedID string,
	routeID string,
	baseShortName string,
	baseType models.VehicleType,
	headsign string,
	tripShortName string,
	stopIDs []string,
	idx *CompactGtfsIndex,
) (shortName string, vehicleType models.VehicleType, callsign string, outHeadsign string, priorityRank int) {
	vehicleType = baseType
	shortName = baseShortName
	outHeadsign = strings.TrimSpace(headsign)
	switch vehicleType {
	case models.VehicleTrain:
		priorityRank = 2
	case models.VehicleMetro, models.VehicleTram:
		priorityRank = 1
	default:
		priorityRank = 3
	}

	typeLabel := "Linea"
	switch vehicleType {
	case models.VehicleMetro:
		typeLabel = "Metro"
	case models.VehicleTram:
		typeLabel = "Tram"
	case models.VehicleTrain:
		typeLabel = "Treno"
	}
	callsign = strings.TrimSpace(typeLabel + " " + shortName)

	switch feedID {
	case "fr-sncf":
		trainNum := tripShortName
		if digits3To6Re.MatchString(outHeadsign) {
			trainNum = outHeadsign
		}
		var stopTag string
		for _, sid := range stopIDs {
			if strings.HasPrefix(sid, "StopPoint:OCE") {
				stopTag = sid
				break
			}
		}
		switch {
		case sncfOuigoRe.MatchString(stopTag):
			vehicleType = models.VehicleTrain
			shortName = "OUIGO"
			callsign = formatTrainCallsign("OUIGO", trainNum)
			priorityRank = 0
		case sncfTgvInouiRe.MatchString(stopTag):
			vehicleType = models.VehicleTrain
			shortName = "TGV"
			callsign = formatTrainCallsign("TGV INOUI", trainNum)
			priorityRank = 0
		case sncfLyriaRe.MatchString(stopTag):
			vehicleType = models.VehicleTrain
			shortName = "Lyria"
			callsign = formatTrainCallsign("TGV Lyria", trainNum)
			priorityRank = 0
		case sncfIceRe.MatchString(stopTag):
			vehicleType = models.VehicleTrain
			shortName = "ICE"
			callsign = formatTrainCallsign("ICE", trainNum)
			priorityRank = 0
		case sncfIcnRe.MatchString(stopTag):
			vehicleType = models.VehicleTrain
			shortName = "ICN"
			callsign = formatTrainCallsign("Intercités Nuit", trainNum)
			priorityRank = 1
		case sncfIcRe.MatchString(stopTag):
			vehicleType = models.VehicleTrain
			shortName = "IC"
			callsign = formatTrainCallsign("Intercités", trainNum)
			priorityRank = 1
		case sncfTramTrainRe.MatchString(stopTag):
			vehicleType = models.VehicleTram
			callsign = strings.TrimSpace("TramTrain " + shortName)
			priorityRank = 2
		case sncfCarRe.MatchString(stopTag):
			vehicleType = models.VehicleBus
			callsign = strings.TrimSpace("Car TER " + shortName)
			priorityRank = 4
		default:
			if shortName != "" && len(shortName) <= 5 {
				shortName = "TER " + shortName
			} else {
				shortName = "TER"
			}
			if trainNum != "" {
				callsign = "TER " + trainNum
			} else {
				callsign = shortName
			}
			priorityRank = 2
		}
		if (outHeadsign == "" || digits3To6Re.MatchString(outHeadsign)) && len(stopIDs) > 0 {
			if st, ok := idx.Stops[stopIDs[len(stopIDs)-1]]; ok && st.Name != "" {
				outHeadsign = st.Name
			}
		}

	case "eu-eurostar":
		num := tripShortName
		if num == "" {
			num = digits3To5PrefixRe.FindString(routeID)
		}
		if num != "" {
			shortName = "ES " + num
			callsign = "Eurostar " + num
		} else {
			shortName = "ES"
			callsign = "Eurostar"
		}
		priorityRank = 0

	case "fr-trenitalia":
		num := tripShortName
		if digits3To5Re.MatchString(routeID) {
			num = routeID
		}
		if num != "" {
			shortName = "FR " + num
			callsign = "Frecciarossa " + num
		} else {
			shortName = "FR"
			callsign = "Frecciarossa"
		}
		priorityRank = 0

	case "de-db-fv":
		if shortName != "" {
			callsign = shortName
		} else {
			callsign = "DB"
		}
		if dbIcePrefixRe.MatchString(shortName) {
			priorityRank = 0
		} else {
			priorityRank = 1
		}

	case "be-sncb":
		if tripShortName != "" {
			callsign = shortName + " " + tripShortName
		} else {
			callsign = "SNCB " + shortName
		}
		if sncbIcPrefixRe.MatchString(shortName) {
			priorityRank = 1
		} else {
			priorityRank = 2
		}

	case "fr-transilien":
		upper := strings.ToUpper(shortName)
		isRer := upper == "A" || upper == "B" || upper == "C" || upper == "D" || upper == "E"
		if isRer {
			shortName = "RER " + upper
		} else {
			shortName = upper
		}
		suffix := ""
		if tripShortName != "" {
			suffix = " · " + tripShortName
		}
		switch {
		case isRer:
			callsign = shortName + suffix
			priorityRank = 1
		case upper == "TER":
			callsign = "TER" + suffix
			priorityRank = 2
		default:
			callsign = "Transilien " + upper + suffix
			priorityRank = 2
		}
	}

	if outHeadsign == "" && len(stopIDs) > 0 {
		if st, ok := idx.Stops[stopIDs[len(stopIDs)-1]]; ok {
			outHeadsign = st.Name
		}
	}
	return shortName, vehicleType, callsign, outHeadsign, priorityRank
}

func formatTrainCallsign(brand, num string) string {
	if num == "" {
		return brand
	}
	return brand + " " + num
}

// InitTfL fetches TfL Underground station StopPoints and triggers an initial arrival poll.
func (w *ScheduleWorker) InitTfL(ctx context.Context) {
	var lines []string
	for _, c := range w.tflConfigs {
		lines = append(lines, c.TfLLines...)
	}
	if len(lines) == 0 {
		return
	}

	for i := 0; i < len(lines); i += 4 {
		if w.isStopped() || ctx.Err() != nil {
			return
		}
		end := i + 4
		if end > len(lines) {
			end = len(lines)
		}
		batch := lines[i:end]
		var wg sync.WaitGroup
		for _, line := range batch {
			wg.Add(1)
			go func(ln string) {
				defer wg.Done()
				reqCtx, cancel := context.WithTimeout(ctx, 8*time.Second)
				defer cancel()
				u := fmt.Sprintf("%s/Line/%s/StopPoints", w.tflBaseURL, ln)
				req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u, nil)
				if err != nil {
					return
				}
				req.Header.Set("Accept", "application/json")
				req.Header.Set("User-Agent", parsers.DefaultUserAgent)
				resp, err := w.httpClient.Do(req)
				if err != nil {
					return
				}
				body, rErr := io.ReadAll(io.LimitReader(resp.Body, 16<<20))
				_ = resp.Body.Close()
				if resp.StatusCode < 200 || resp.StatusCode >= 300 || rErr != nil {
					return
				}
				var list []struct {
					ID         string   `json:"id"`
					NaptanID   string   `json:"naptanId"`
					CommonName string   `json:"commonName"`
					Lat        *float64 `json:"lat"`
					Lon        *float64 `json:"lon"`
				}
				if err := json.Unmarshal(body, &list); err != nil {
					return
				}
				w.mu.Lock()
				for _, sp := range list {
					id := sp.NaptanID
					if id == "" {
						id = sp.ID
					}
					if id == "" || sp.Lat == nil || sp.Lon == nil || !geo.IsFinite(*sp.Lat) || !geo.IsFinite(*sp.Lon) {
						continue
					}
					name := tflStationSuffixRe.ReplaceAllString(sp.CommonName, "")
					if name == "" {
						name = id
					}
					w.tflStations[id] = tflStationMeta{
						id:   id,
						name: name,
						lat:  *sp.Lat,
						lon:  *sp.Lon,
					}
				}
				w.mu.Unlock()
			}(line)
		}
		wg.Wait()
	}

	w.mu.Lock()
	loaded := len(w.tflStations) > 0
	w.tflStationsLoaded = loaded
	w.mu.Unlock()
	if loaded {
		w.PollTfLArrivals(ctx)
	}
}

// PollTfLArrivals polls TfL Line Arrivals and synthesizes interpolated London Underground vehicles.
func (w *ScheduleWorker) PollTfLArrivals(ctx context.Context) {
	if w.isStopped() {
		return
	}
	w.mu.RLock()
	stationsLoaded := w.tflStationsLoaded
	w.mu.RUnlock()
	if !stationsLoaded {
		return
	}

	var lines []string
	for _, c := range w.tflConfigs {
		lines = append(lines, c.TfLLines...)
	}
	if len(lines) == 0 {
		return
	}

	w.pollMu.Lock()
	if w.isPollingTfL {
		w.pollMu.Unlock()
		return
	}
	w.isPollingTfL = true
	w.pollMu.Unlock()

	defer func() {
		w.pollMu.Lock()
		w.isPollingTfL = false
		w.pollMu.Unlock()
	}()

	reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()
	u := fmt.Sprintf("%s/Line/%s/Arrivals", w.tflBaseURL, strings.Join(lines, ","))
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, u, nil)
	if err != nil {
		return
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", parsers.DefaultUserAgent)

	resp, err := w.httpClient.Do(req)
	if err != nil {
		return
	}
	body, rErr := io.ReadAll(io.LimitReader(resp.Body, 32<<20))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || rErr != nil {
		return
	}

	var preds []tflPrediction
	if err := json.Unmarshal(body, &preds); err != nil {
		return
	}

	w.mu.RLock()
	stations := make(map[string]tflStationMeta, len(w.tflStations))
	for k, v := range w.tflStations {
		stations[k] = v
	}
	w.mu.RUnlock()

	byTrain := make(map[string][]tflPrediction)
	for _, p := range preds {
		if p.VehicleID == "" || p.LineID == "" || p.NaptanID == "" || p.TimeToStation == nil {
			continue
		}
		if _, ok := stations[p.NaptanID]; !ok {
			continue
		}
		key := p.LineID + ":" + p.VehicleID
		byTrain[key] = append(byTrain[key], p)
	}

	now := time.Now().UnixMilli()
	batch := make([]models.VehicleRecord, 0, len(byTrain))
	routesUpdate := make(map[string]tflTrackedRoute, len(byTrain))

	for key, list := range byTrain {
		sort.Slice(list, func(i, j int) bool {
			return *list[i].TimeToStation < *list[j].TimeToStation
		})
		next := list[0]
		stNext, ok := stations[next.NaptanID]
		if !ok {
			continue
		}

		lat, lon := stNext.lat, stNext.lon
		heading := 0.0
		if len(list) > 1 {
			if second, ok := stations[list[1].NaptanID]; ok {
				heading = geo.ComputeBearingDegrees(stNext.lat, stNext.lon, second.lat, second.lon)
				fracBack := math.Min(0.45, math.Max(0.02, *next.TimeToStation/180.0))
				lat = stNext.lat - (second.lat-stNext.lat)*fracBack
				lon = stNext.lon - (second.lon-stNext.lon)*fracBack
			}
		}

		vid := "london-tfl:" + key
		lineName := next.LineName
		if lineName == "" {
			lineName = next.LineID
		}
		if lineName == "" {
			lineName = "Tube"
		}
		shortRoute := strings.ToUpper(lineName)
		if len(shortRoute) > 5 {
			shortRoute = shortRoute[:5]
		}

		stops := make([]models.RouteStopInfo, 0, len(list))
		for idx, p := range list {
			st, hasSt := stations[p.NaptanID]
			etaMs := now + int64(math.Round(*p.TimeToStation*1000.0))
			stopLat, stopLon := stNext.lat, stNext.lon
			stopName := p.StationName
			if hasSt {
				stopLat, stopLon = st.lat, st.lon
				stopName = st.name
			}
			if stopName == "" {
				stopName = p.NaptanID
			}
			if stopName == "" {
				stopName = "Station"
			}
			seq := idx + 1
			isNext := idx == 0
			isPassed := false
			stops = append(stops, models.RouteStopInfo{
				ID:              p.NaptanID,
				Name:            stopName,
				Lat:             stopLat,
				Lon:             stopLon,
				Sequence:        &seq,
				ArrivalTimeMs:   &etaMs,
				ScheduledTimeMs: &etaMs,
				RealTimeMs:      &etaMs,
				IsNext:          &isNext,
				IsPassed:        &isPassed,
			})
		}

		dest := next.DestinationName
		if dest == "" {
			dest = next.Towards
		}
		dest = strings.TrimSpace(tflStationSuffixRe.ReplaceAllString(dest, ""))

		routesUpdate[vid] = tflTrackedRoute{
			stops:       stops,
			destination: dest,
			lineName:    lineName,
		}

		speed := 12.0
		if *next.TimeToStation <= 15 {
			speed = 0
		}

		batch = append(batch, models.VehicleRecord{
			ID:        vid,
			Type:      models.VehicleMetro,
			Callsign:  fmt.Sprintf("Tube %s · %s", lineName, next.VehicleID),
			Lat:       lat,
			Lon:       lon,
			Altitude:  0,
			Speed:     speed,
			Heading:   heading,
			UpdatedAt: now,
			Meta: &models.VehicleMeta{
				Operator:     "TfL London Underground",
				City:         "London",
				RouteID:      shortRoute,
				RawRouteID:   next.LineID,
				VehicleRawID: next.VehicleID,
				StopID:       next.NaptanID,
				Source:       "london-tfl",
			},
		})
	}

	w.mu.Lock()
	w.tflRoutesByVehicleID = routesUpdate
	w.mu.Unlock()

	if len(batch) > 0 && !w.isStopped() {
		w.store.UpsertBatch(batch)
	}
}

// GetTflVehicleRoute returns route stops and polyline for a TfL Underground vehicle.
func (w *ScheduleWorker) GetTflVehicleRoute(
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
) *models.VehicleRouteDetails {
	w.mu.RLock()
	info, ok := w.tflRoutesByVehicleID[vehicle.ID]
	w.mu.RUnlock()
	if !ok {
		return nil
	}

	shape := make([]models.CoordPair, 0, len(info.stops))
	for _, s := range info.stops {
		shape = append(shape, models.CoordPair{s.Lat, s.Lon})
	}
	var nextStop *models.RouteStopInfo
	if len(info.stops) > 0 {
		ns := info.stops[0]
		nextStop = &ns
	}
	var routeShort string
	if vehicle.Meta != nil {
		routeShort = vehicle.Meta.RouteID
	}
	if trail == nil {
		trail = make([]models.CoordPair, 0)
	}

	return &models.VehicleRouteDetails{
		VehicleID:      vehicle.ID,
		RouteShortName: routeShort,
		RouteLongName:  info.lineName + " Line",
		Destination:    info.destination,
		NextStop:       nextStop,
		PreviousStops:  make([]models.RouteStopInfo, 0),
		UpcomingStops:  info.stops,
		AllStops:       info.stops,
		Shape:          shape,
		Trail:          trail,
		Source:         "gtfs",
	}
}

func (w *ScheduleWorker) initScheduleFeeds(ctx context.Context) {
	ordered := make([]*config.TransitFeedConfig, len(w.scheduleConfigs))
	copy(ordered, w.scheduleConfigs)
	sort.SliceStable(ordered, func(i, j int) bool {
		pi, pj := 50, 50
		if ordered[i].Schedule != nil && ordered[i].Schedule.LoadPriority > 0 {
			pi = ordered[i].Schedule.LoadPriority
		}
		if ordered[j].Schedule != nil && ordered[j].Schedule.LoadPriority > 0 {
			pj = ordered[j].Schedule.LoadPriority
		}
		return pi < pj
	})

	for _, src := range ordered {
		if w.isStopped() || ctx.Err() != nil {
			return
		}
		if src.StaticGTFSURL == "" {
			continue
		}
		if err := w.LoadSingleScheduleFeed(ctx, src); err != nil {
			log.Printf("[ScheduleWorker] Impossibile caricare %s: %v", src.ID, err)
		}
	}

	w.mu.RLock()
	loadedSet := make(map[string]struct{}, len(w.scheduleFeeds))
	for _, f := range w.scheduleFeeds {
		loadedSet[f.cfg.ID] = struct{}{}
	}
	w.mu.RUnlock()

	var missing []*config.TransitFeedConfig
	for _, src := range ordered {
		if src.StaticGTFSURL == "" {
			continue
		}
		if _, ok := loadedSet[src.ID]; !ok {
			missing = append(missing, src)
		}
	}
	if len(missing) > 0 && !w.isStopped() {
		t := time.NewTimer(4 * time.Second)
		select {
		case <-t.C:
		case <-ctx.Done():
			t.Stop()
			return
		}
		for _, src := range missing {
			if w.isStopped() || ctx.Err() != nil {
				break
			}
			_ = w.LoadSingleScheduleFeed(ctx, src)
		}
	}

	w.PollScheduledRtUpdates(ctx)
}

// PollScheduledRtUpdates refreshes TripUpdates delays/cancellations for loaded schedule feeds.
func (w *ScheduleWorker) PollScheduledRtUpdates(ctx context.Context) {
	if w.isStopped() {
		return
	}
	w.mu.RLock()
	rtFeeds := make([]*loadedScheduleFeed, 0)
	for _, f := range w.scheduleFeeds {
		if f.cfg.TripUpdatesURL != "" {
			rtFeeds = append(rtFeeds, f)
		}
	}
	w.mu.RUnlock()
	if len(rtFeeds) == 0 {
		return
	}

	w.pollMu.Lock()
	if w.isPollingRT {
		w.pollMu.Unlock()
		return
	}
	w.isPollingRT = true
	w.pollMu.Unlock()

	defer func() {
		w.pollMu.Lock()
		w.isPollingRT = false
		w.pollMu.Unlock()
	}()

	var wg sync.WaitGroup
	for _, feed := range rtFeeds {
		wg.Add(1)
		go func(f *loadedScheduleFeed) {
			defer wg.Done()
			w.refreshScheduleFeedRt(ctx, f)
		}(feed)
	}
	wg.Wait()
}

func (w *ScheduleWorker) refreshScheduleFeedRt(ctx context.Context, feed *loadedScheduleFeed) {
	if feed.cfg.TripUpdatesURL == "" || w.isStopped() {
		return
	}
	reqCtx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, feed.cfg.TripUpdatesURL, nil)
	if err != nil {
		return
	}
	for k, v := range parsers.BuildHeadersForURL(feed.cfg.TripUpdatesURL, feed.cfg.Headers, "application/x-protobuf, application/octet-stream, */*") {
		req.Header.Set(k, v)
	}

	resp, err := w.httpClient.Do(req)
	if err != nil {
		return
	}
	body, rErr := io.ReadAll(io.LimitReader(resp.Body, 48<<20))
	_ = resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 || rErr != nil {
		return
	}

	var msg gtfs.FeedMessage
	if err := proto.Unmarshal(body, &msg); err != nil {
		return
	}

	next := make(map[string]scheduledRtUpdate)
	for _, entity := range msg.Entity {
		tu := entity.GetTripUpdate()
		if tu == nil || tu.GetTrip() == nil {
			continue
		}
		tid := strings.TrimSpace(tu.GetTrip().GetTripId())
		if tid == "" {
			continue
		}
		isCancelled := tu.GetTrip().GetScheduleRelationship() == gtfs.TripDescriptor_CANCELED

		var delayPtr *int
		if tu.Delay != nil {
			d := int(*tu.Delay)
			delayPtr = &d
		} else {
			for _, stu := range tu.GetStopTimeUpdate() {
				if stu.Arrival != nil && stu.Arrival.Delay != nil {
					d := int(*stu.Arrival.Delay)
					delayPtr = &d
					break
				}
				if stu.Departure != nil && stu.Departure.Delay != nil {
					d := int(*stu.Departure.Delay)
					delayPtr = &d
					break
				}
			}
		}

		next[tid] = scheduledRtUpdate{
			delaySec:    delayPtr,
			isCancelled: isCancelled,
		}
	}

	if len(next) > 0 {
		feed.rtMu.Lock()
		feed.rtUpdates = next
		feed.rtMu.Unlock()
	}
}

// LoadSingleScheduleFeed downloads and indexes a scheduled GTFS ZIP feed.
func (w *ScheduleWorker) LoadSingleScheduleFeed(ctx context.Context, src *config.TransitFeedConfig) error {
	if src == nil || src.StaticGTFSURL == "" {
		return fmt.Errorf("missing staticGtfsUrl")
	}
	zr, cleanup, err := openRemoteZip(ctx, w.httpClient, src.StaticGTFSURL, src.Headers, defaultZipDownloadTimeout)
	if err != nil {
		return err
	}
	defer func() { _ = cleanup() }()
	return w.LoadScheduleFromReader(ctx, src, zr, time.Now().UnixMilli())
}

// LoadScheduleFromReader parses and indexes a scheduled GTFS feed from an open *zip.Reader.
func (w *ScheduleWorker) LoadScheduleFromReader(
	ctx context.Context,
	src *config.TransitFeedConfig,
	zr *zip.Reader,
	nowMs int64,
) error {
	wanted := map[string]struct{}{
		"agency.txt":         {},
		"routes.txt":         {},
		"stops.txt":          {},
		"trips.txt":          {},
		"calendar.txt":       {},
		"calendar_dates.txt": {},
		"shapes.txt":         {},
	}
	files := readZipEntries(zr, wanted, maxSelectiveEntryBytes)
	if w.isStopped() || ctx.Err() != nil {
		return ctx.Err()
	}
	if len(files) == 0 {
		return fmt.Errorf("%s: archivio ZIP vuoto o non raggiungibile", src.ID)
	}

	idx := BuildCompactGtfsIndex(files)
	clock := GetZonedClock(idx.AgencyTimezone, nowMs)
	activeServices := computeActiveServices(files["calendar.txt"], files["calendar_dates.txt"], clock.YYYYMMDD, clock.WeekdayIdx)

	// Fallback when calendar.txt end_date expired (e.g. milano-atm).
	if len(activeServices) == 0 {
		dayCol := dayColumnNames[clock.WeekdayIdx]
		forEachCSVRow(files["calendar.txt"], func(h map[string]int, row []string) {
			sid := getCSVCol(h, row, "service_id")
			flag := getCSVCol(h, row, dayCol)
			if sid != "" && flag == "1" {
				activeServices[sid] = struct{}{}
			}
		})
	}

	routeTypes := make(map[string]string)
	forEachCSVRow(files["routes.txt"], func(h map[string]int, row []string) {
		rid := getCSVCol(h, row, "route_id")
		if rid != "" {
			routeTypes[rid] = getCSVCol(h, row, "route_type")
		}
	})

	targetSeedFeedID := src.ID
	if src.Schedule != nil && src.Schedule.OverlayFeedID != "" {
		targetSeedFeedID = src.Schedule.OverlayFeedID
	}
	if w.synthesizer != nil {
		if src.Schedule == nil || src.Schedule.Mode != "metro-only" {
			w.synthesizer.RegisterFeeds([]*config.TransitFeedConfig{src})
		}
		w.synthesizer.SeedStaticIndex(targetSeedFeedID, idx)
	}

	type rawStopTime struct {
		stopID string
		seq    int
		sec    int
	}
	type pendingTrip struct {
		routeID       string
		shortName     string
		vehicleType   models.VehicleType
		headsign      string
		tripShortName string
		shapeID       string
		stops         []rawStopTime
	}

	targetTrips := make(map[string]*pendingTrip)
	parseTargetTrips := func(filterServices map[string]struct{}) {
		targetTrips = make(map[string]*pendingTrip)
		forEachCSVRow(files["trips.txt"], func(h map[string]int, row []string) {
			tid := getCSVCol(h, row, "trip_id")
			rid := getCSVCol(h, row, "route_id")
			sid := getCSVCol(h, row, "service_id")
			if tid == "" || rid == "" {
				return
			}
			if len(filterServices) > 0 && sid != "" {
				if _, ok := filterServices[sid]; !ok {
					return
				}
			}
			shortName := rid
			if rMeta, ok := idx.Routes[rid]; ok && strings.TrimSpace(rMeta.ShortName) != "" {
				shortName = strings.TrimSpace(rMeta.ShortName)
			}
			vType, cleanRoute, ok := resolveScheduledRouteType(src, rid, shortName, routeTypes[rid])
			if !ok {
				return
			}
			targetTrips[tid] = &pendingTrip{
				routeID:       rid,
				shortName:     trailingURe.ReplaceAllString(cleanRoute, ""),
				vehicleType:   vType,
				headsign:      getCSVCol(h, row, "trip_headsign"),
				tripShortName: getCSVCol(h, row, "trip_short_name"),
				shapeID:       getCSVCol(h, row, "shape_id"),
			}
		})
	}

	parseTargetTrips(activeServices)
	if len(targetTrips) == 0 && len(activeServices) > 0 {
		parseTargetTrips(nil)
	}

	// Release raw CSV buffers before streaming stop_times.txt.
	files = nil

	if w.isStopped() || len(targetTrips) == 0 {
		return nil
	}

	streamZipEntryCSV(zr, "stop_times.txt", func(h map[string]int, row []string) bool {
		if w.isStopped() || ctx.Err() != nil {
			return false
		}
		tid := getCSVCol(h, row, "trip_id")
		entry, ok := targetTrips[tid]
		if !ok {
			return true
		}
		stopID := getCSVCol(h, row, "stop_id")
		if stopID == "" {
			return true
		}
		if _, exists := idx.Stops[stopID]; !exists {
			return true
		}
		timeStr := getCSVCol(h, row, "departure_time")
		if timeStr == "" {
			timeStr = getCSVCol(h, row, "arrival_time")
		}
		sec := parseClockToSec(timeStr)
		if sec < 0 {
			return true
		}
		seq, err := strconv.Atoi(getCSVCol(h, row, "stop_sequence"))
		if err != nil {
			seq = len(entry.stops) + 1
		}
		entry.stops = append(entry.stops, rawStopTime{stopID: stopID, seq: seq, sec: sec})
		return true
	})

	compactTrips := make([]compactScheduledTrip, 0, len(targetTrips))
	for tripID, t := range targetTrips {
		if len(t.stops) < 2 {
			continue
		}
		sort.Slice(t.stops, func(i, j int) bool { return t.stops[i].seq < t.stops[j].seq })
		stopIDs := make([]string, len(t.stops))
		stopSecs := make([]int32, len(t.stops))
		for i, st := range t.stops {
			stopIDs[i] = st.stopID
			stopSecs[i] = int32(st.sec)
		}
		shortName, vType, callsign, headsign, priorityRank := enrichScheduledTripIdentity(
			src.ID,
			t.routeID,
			t.shortName,
			t.vehicleType,
			t.headsign,
			t.tripShortName,
			stopIDs,
			idx,
		)
		compactTrips = append(compactTrips, compactScheduledTrip{
			tripID:       tripID,
			routeID:      t.routeID,
			shortName:    shortName,
			vehicleType:  vType,
			priorityRank: priorityRank,
			callsign:     callsign,
			headsign:     headsign,
			shapeID:      t.shapeID,
			startSec:     int(stopSecs[0]),
			endSec:       int(stopSecs[len(stopSecs)-1]),
			stopIDs:      stopIDs,
			stopSecs:     stopSecs,
		})
	}

	sort.SliceStable(compactTrips, func(i, j int) bool {
		pi := scheduleModePriority[compactTrips[i].vehicleType]
		pj := scheduleModePriority[compactTrips[j].vehicleType]
		if pi != pj {
			return pi < pj
		}
		return compactTrips[i].priorityRank < compactTrips[j].priorityRank
	})

	stopArrivals := make(map[string][]stopArrivalRef)
	stopTypeOverrides := make(map[string]models.VehicleType)
	for ti := range compactTrips {
		trip := &compactTrips[ti]
		for si, sID := range trip.stopIDs {
			if existingType, ok := stopTypeOverrides[sID]; !ok || scheduleModePriority[trip.vehicleType] < scheduleModePriority[existingType] {
				stopTypeOverrides[sID] = trip.vehicleType
				if parent := idx.Stops[sID].ParentStation; parent != "" {
					if exParent, ok := stopTypeOverrides[parent]; !ok || scheduleModePriority[trip.vehicleType] < scheduleModePriority[exParent] {
						stopTypeOverrides[parent] = trip.vehicleType
					}
				}
			}
			stopArrivals[sID] = append(stopArrivals[sID], stopArrivalRef{
				tripIdx: ti,
				sec:     int(trip.stopSecs[si]),
			})
		}
	}

	if w.synthesizer != nil && len(stopTypeOverrides) > 0 {
		w.synthesizer.RegisterStopTypeOverrides(targetSeedFeedID, stopTypeOverrides)
	}

	if len(compactTrips) == 0 || w.isStopped() {
		return nil
	}

	tripsByID := make(map[string]*compactScheduledTrip, len(compactTrips))
	for i := range compactTrips {
		tripsByID[compactTrips[i].tripID] = &compactTrips[i]
	}

	loaded := &loadedScheduleFeed{
		cfg:          src,
		idx:          idx,
		trips:        compactTrips,
		tripsByID:    tripsByID,
		stopArrivals: stopArrivals,
		rtUpdates:    make(map[string]scheduledRtUpdate),
	}

	w.mu.Lock()
	w.scheduleFeeds = append(w.scheduleFeeds, loaded)
	w.mu.Unlock()

	log.Printf("[ScheduleWorker] Caricato %s: %d corse attive oggi", src.ID, len(compactTrips))
	if src.TripUpdatesURL != "" {
		w.refreshScheduleFeedRt(ctx, loaded)
	}
	w.EmitActiveScheduledVehicles(nowMs)
	return nil
}

// GetScheduledTripStopTimes returns ordered stop times for a loaded scheduled feed + tripId.
func (w *ScheduleWorker) GetScheduledTripStopTimes(sourceID, tripID string) []ScheduledTripStopTime {
	w.mu.RLock()
	var feed *loadedScheduleFeed
	for _, f := range w.scheduleFeeds {
		if f.cfg.ID == sourceID {
			feed = f
			break
		}
	}
	w.mu.RUnlock()
	if feed == nil {
		return nil
	}
	trip, ok := feed.tripsByID[tripID]
	if !ok {
		return nil
	}

	rows := make([]ScheduledTripStopTime, len(trip.stopIDs))
	for i, sID := range trip.stopIDs {
		sec := int(trip.stopSecs[i])
		rows[i] = ScheduledTripStopTime{
			StopID:     sID,
			Sequence:   i + 1,
			ArrivalSec: &sec,
		}
	}
	return rows
}

// GetScheduledStopArrivals returns scheduled (+RT adjusted) arrivals for a given stopId.
func (w *ScheduleWorker) GetScheduledStopArrivals(
	scheduleFeedID string,
	stopID string,
	nowMs int64,
) []models.StopArrivalInfo {
	w.mu.RLock()
	var feed *loadedScheduleFeed
	for _, f := range w.scheduleFeeds {
		if f.cfg.ID == scheduleFeedID {
			feed = f
			break
		}
	}
	w.mu.RUnlock()
	if feed == nil {
		return []models.StopArrivalInfo{}
	}

	entries := feed.stopArrivals[stopID]
	if len(entries) == 0 {
		return []models.StopArrivalInfo{}
	}

	clock := GetZonedClock(feed.idx.AgencyTimezone, nowMs)
	checkAfterMidnight := clock.SecOfDay
	if clock.SecOfDay < 12_600 {
		checkAfterMidnight = clock.SecOfDay + 86_400
	}

	type sortableArrival struct {
		arrival  models.StopArrivalInfo
		sortSec  int
		isPassed bool
	}

	feed.rtMu.RLock()
	rtMap := feed.rtUpdates
	feed.rtMu.RUnlock()

	results := make([]sortableArrival, 0, len(entries))
	for _, item := range entries {
		if item.sec < 0 || item.sec > 108_000 {
			continue
		}
		trip := &feed.trips[item.tripIdx]
		useYesterdayPostMidnight := checkAfterMidnight != clock.SecOfDay &&
			item.sec >= checkAfterMidnight-1_800 &&
			item.sec >= 86_400

		var deltaSec int
		if useYesterdayPostMidnight {
			deltaSec = item.sec - (clock.SecOfDay + 86_400)
		} else {
			deltaSec = item.sec - clock.SecOfDay
		}
		schedMs := nowMs + int64(deltaSec)*1000

		rt, hasRT := rtMap[trip.tripID]
		delaySec := 0
		if hasRT && rt.delaySec != nil {
			delaySec = *rt.delaySec
		}
		realMs := schedMs + int64(delaySec)*1000

		vid := feed.cfg.ID + ":" + trip.tripID
		_, isActive := w.store.Get(vid)
		isPassed := float64(realMs-nowMs)/1000.0 < -60.0

		line := trip.shortName
		if line == "" {
			if trip.vehicleType == models.VehicleMetro {
				line = "M1"
			} else {
				line = "Linea"
			}
		}

		var vehicleIDStr string
		if isActive {
			vehicleIDStr = vid
		}
		var isCancelledPtr *bool
		if hasRT && rt.isCancelled {
			t := true
			isCancelledPtr = &t
		}
		isLive := isActive || hasRT
		delayCopy := delaySec
		schedCopy := schedMs
		realCopy := realMs
		passedCopy := isPassed

		results = append(results, sortableArrival{
			sortSec:  item.sec + delaySec,
			isPassed: isPassed,
			arrival: models.StopArrivalInfo{
				TripID:          trip.tripID,
				VehicleID:       vehicleIDStr,
				VehicleType:     trip.vehicleType,
				Line:            line,
				Operator:        feed.cfg.Operator,
				Source:          feed.cfg.ID,
				Destination:     trip.headsign,
				StopID:          stopID,
				ScheduledTimeMs: &schedCopy,
				RealTimeMs:      &realCopy,
				DelaySec:        &delayCopy,
				IsCancelled:     isCancelledPtr,
				IsLive:          &isLive,
				IsPassed:        &passedCopy,
			},
		})
	}

	sort.SliceStable(results, func(i, j int) bool {
		if results[i].isPassed != results[j].isPassed {
			return !results[i].isPassed
		}
		return results[i].sortSec < results[j].sortSec
	})

	limit := len(results)
	if limit > 500 {
		limit = 500
	}
	out := make([]models.StopArrivalInfo, limit)
	for i := 0; i < limit; i++ {
		out[i] = results[i].arrival
	}
	return out
}

// EmitActiveScheduledVehicles interpolates currently active trips and upserts them into SpatialStore.
func (w *ScheduleWorker) EmitActiveScheduledVehicles(nowMs int64) {
	if w.isStopped() {
		return
	}
	w.mu.RLock()
	feeds := append([]*loadedScheduleFeed(nil), w.scheduleFeeds...)
	w.mu.RUnlock()
	if len(feeds) == 0 {
		return
	}

	var batch []models.VehicleRecord
	activeMap := make(map[string]struct {
		feed *loadedScheduleFeed
		trip *compactScheduledTrip
	})

	for _, feed := range feeds {
		clock := GetZonedClock(feed.idx.AgencyTimezone, nowMs)
		afterMidnightSec := clock.SecOfDay
		if clock.SecOfDay < 12_600 {
			afterMidnightSec = clock.SecOfDay + 86_400
		}
		maxSurface := 800
		if feed.cfg.Schedule != nil && feed.cfg.Schedule.MaxSurfaceVehicles > 0 {
			maxSurface = feed.cfg.Schedule.MaxSurfaceVehicles
		}
		nonMetroCount := 0

		feed.rtMu.RLock()
		rtMap := feed.rtUpdates
		feed.rtMu.RUnlock()

		for ti := range feed.trips {
			trip := &feed.trips[ti]
			rt, hasRT := rtMap[trip.tripID]
			if hasRT && rt.isCancelled {
				continue
			}
			delayOffsetSec := 0
			if hasRT && rt.delaySec != nil {
				delayOffsetSec = *rt.delaySec
			}
			shiftedNow := clock.SecOfDay - delayOffsetSec
			shiftedAfterMidnight := afterMidnightSec - delayOffsetSec

			activeSec := shiftedNow
			if shiftedNow < trip.startSec || shiftedNow > trip.endSec {
				if afterMidnightSec != clock.SecOfDay &&
					shiftedAfterMidnight >= trip.startSec &&
					shiftedAfterMidnight <= trip.endSec {
					activeSec = shiftedAfterMidnight
				} else {
					continue
				}
			}

			if trip.vehicleType != models.VehicleMetro {
				if nonMetroCount >= maxSurface {
					continue
				}
				nonMetroCount++
			}

			segIdx := 0
			for segIdx+1 < len(trip.stopSecs) && int(trip.stopSecs[segIdx+1]) < activeSec {
				segIdx++
			}
			nextIdx := segIdx + 1
			if nextIdx >= len(trip.stopIDs) {
				nextIdx = len(trip.stopIDs) - 1
			}

			sA, okA := feed.idx.Stops[trip.stopIDs[segIdx]]
			sB, okB := feed.idx.Stops[trip.stopIDs[nextIdx]]
			if !okA || !okB {
				continue
			}

			tA := int(trip.stopSecs[segIdx])
			tB := int(trip.stopSecs[nextIdx])
			span := tB - tA
			if span < 1 {
				span = 1
			}
			frac := math.Min(1, math.Max(0, float64(activeSec-tA)/float64(span)))

			lat := sA.Lat + (sB.Lat-sA.Lat)*frac
			lon := sA.Lon + (sB.Lon-sA.Lon)*frac
			heading := geo.ComputeBearingDegrees(sA.Lat, sA.Lon, sB.Lat, sB.Lon)
			segDistM := geo.HaversineMeters(sA.Lat, sA.Lon, sB.Lat, sB.Lon)

			maxSpeedMps := 20.0
			switch trip.vehicleType {
			case models.VehicleTrain:
				maxSpeedMps = 92
			case models.VehicleMetro:
				maxSpeedMps = 24
			}

			var computedSpeed float64
			if span > 1 && segDistM > 5 {
				computedSpeed = math.Min(maxSpeedMps, math.Max(4, segDistM/float64(span)))
			} else {
				switch trip.vehicleType {
				case models.VehicleMetro:
					computedSpeed = 11
				case models.VehicleTrain:
					computedSpeed = 36
				default:
					computedSpeed = 6.5
				}
			}

			vid := feed.cfg.ID + ":" + trip.tripID
			activeMap[vid] = struct {
				feed *loadedScheduleFeed
				trip *compactScheduledTrip
			}{feed: feed, trip: trip}

			var isLongDistancePtr *bool
			if trip.vehicleType == models.VehicleBus {
				firstStop, ok1 := feed.idx.Stops[trip.stopIDs[0]]
				midStop, ok2 := feed.idx.Stops[trip.stopIDs[len(trip.stopIDs)/2]]
				lastStop, ok3 := feed.idx.Stops[trip.stopIDs[len(trip.stopIDs)-1]]
				busSpanM := 0.0
				if ok1 && ok3 {
					busSpanM = math.Max(busSpanM, geo.HaversineMeters(firstStop.Lat, firstStop.Lon, lastStop.Lat, lastStop.Lon))
				}
				if ok1 && ok2 {
					busSpanM = math.Max(busSpanM, geo.HaversineMeters(firstStop.Lat, firstStop.Lon, midStop.Lat, midStop.Lon))
				}
				if busSpanM >= 25_000 || longDistanceBusRegex.MatchString(feed.cfg.Operator+" "+feed.cfg.ID+" "+feed.cfg.City) {
					t := true
					isLongDistancePtr = &t
				}
			}

			isSched := !hasRT
			batch = append(batch, models.VehicleRecord{
				ID:        vid,
				Type:      trip.vehicleType,
				Callsign:  trip.callsign,
				Lat:       lat,
				Lon:       lon,
				Altitude:  0,
				Speed:     computedSpeed,
				Heading:   heading,
				UpdatedAt: nowMs,
				Meta: &models.VehicleMeta{
					Operator:       feed.cfg.Operator,
					City:           feed.cfg.City,
					RouteID:        trip.shortName,
					RawRouteID:     trip.routeID,
					TripID:         trip.tripID,
					StopID:         trip.stopIDs[nextIdx],
					IsScheduled:    &isSched,
					IsLongDistance: isLongDistancePtr,
					Source:         feed.cfg.ID,
				},
			})
		}
	}

	w.mu.Lock()
	w.scheduledTripsByVehicle = activeMap
	w.mu.Unlock()

	if len(batch) > 0 && !w.isStopped() {
		w.store.UpsertBatch(batch)
	}
}

// GetScheduledVehicleRoute resolves stop progress and polyline shape for a synthesized scheduled vehicle.
func (w *ScheduleWorker) GetScheduledVehicleRoute(
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
) *models.VehicleRouteDetails {
	w.mu.RLock()
	entry, ok := w.scheduledTripsByVehicle[vehicle.ID]
	w.mu.RUnlock()
	if !ok {
		return nil
	}

	feed := entry.feed
	trip := entry.trip
	now := time.Now().UnixMilli()
	dayInfo := GetZonedClock(feed.idx.AgencyTimezone, now)

	feed.rtMu.RLock()
	rt, hasRT := feed.rtUpdates[trip.tripID]
	feed.rtMu.RUnlock()

	var realDelayPtr *int
	delayOffsetSec := 0
	if hasRT && rt.delaySec != nil {
		d := *rt.delaySec
		realDelayPtr = &d
		delayOffsetSec = d
	}
	effectiveSec := dayInfo.SecOfDay - delayOffsetSec

	nextIdx := -1
	for i, s := range trip.stopSecs {
		if int(s) >= effectiveSec {
			nextIdx = i
			break
		}
	}
	if nextIdx < 0 {
		nextIdx = len(trip.stopIDs) - 1
	}

	allStops := make([]models.RouteStopInfo, 0, len(trip.stopIDs))
	for i, sID := range trip.stopIDs {
		st, hasSt := feed.idx.Stops[sID]
		if !hasSt {
			continue
		}
		stopSec := int64(trip.stopSecs[i])
		baseMidnight := dayInfo.MidnightEpochMs
		if stopSec >= 86_400 {
			yestDiff := math.Abs(float64(dayInfo.YesterdayMidnightEpochMs + stopSec*1000 - now))
			todayDiff := math.Abs(float64(dayInfo.MidnightEpochMs + stopSec*1000 - now))
			if yestDiff < todayDiff {
				baseMidnight = dayInfo.YesterdayMidnightEpochMs
			}
		}
		schedMs := baseMidnight + stopSec*1000
		var realMsPtr *int64
		arrMs := schedMs
		if realDelayPtr != nil {
			r := schedMs + int64(*realDelayPtr)*1000
			realMsPtr = &r
			arrMs = r
		}
		seq := i + 1
		isPassed := i < nextIdx
		isNext := i == nextIdx
		allStops = append(allStops, models.RouteStopInfo{
			ID:              sID,
			Code:            st.Code,
			Name:            st.Name,
			Lat:             st.Lat,
			Lon:             st.Lon,
			Sequence:        &seq,
			ArrivalTimeMs:   &arrMs,
			ScheduledTimeMs: &schedMs,
			RealTimeMs:      realMsPtr,
			DelaySec:        realDelayPtr,
			IsPassed:        &isPassed,
			IsNext:          &isNext,
		})
	}

	shape := make([]models.CoordPair, 0)
	if trip.shapeID != "" {
		if flat, ok := feed.idx.Shapes[trip.shapeID]; ok {
			for i := 0; i+1 < len(flat); i += 2 {
				shape = append(shape, models.CoordPair{float64(flat[i]), float64(flat[i+1])})
			}
		}
	}
	if len(shape) == 0 {
		for _, st := range allStops {
			shape = append(shape, models.CoordPair{st.Lat, st.Lon})
		}
	}

	var nextStopPtr *models.RouteStopInfo
	previousStops := make([]models.RouteStopInfo, 0)
	upcomingStops := make([]models.RouteStopInfo, 0)
	if nextIdx >= 0 && nextIdx < len(allStops) {
		ns := allStops[nextIdx]
		nextStopPtr = &ns
		previousStops = append(previousStops, allStops[:nextIdx]...)
		upcomingStops = append(upcomingStops, allStops[nextIdx:]...)
	}

	dest := trip.headsign
	if dest == "" && len(allStops) > 0 {
		dest = allStops[len(allStops)-1].Name
	}

	var isCancelledPtr *bool
	if hasRT && rt.isCancelled {
		t := true
		isCancelledPtr = &t
	}
	if trail == nil {
		trail = make([]models.CoordPair, 0)
	}

	return &models.VehicleRouteDetails{
		VehicleID:      vehicle.ID,
		RouteShortName: trip.shortName,
		RouteLongName:  feed.idx.Routes[trip.routeID].LongName,
		Destination:    dest,
		NextStop:       nextStopPtr,
		PreviousStops:  previousStops,
		UpcomingStops:  upcomingStops,
		AllStops:       allStops,
		Shape:          shape,
		Trail:          trail,
		DelaySec:       realDelayPtr,
		IsCancelled:    isCancelledPtr,
		Source:         "gtfs",
	}
}
