package route

import (
	"container/list"
	"context"
	"errors"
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
	gtfspkg "livetracking-backend/internal/gtfs"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/parsers"
	"livetracking-backend/internal/services/poi"
	"livetracking-backend/internal/store"
	"livetracking-backend/internal/workers"
)

const (
	defaultStaticTTL       = 30 * time.Hour
	stopsBBoxCacheTTL      = 45 * time.Second
	stopArrivalsCacheTTL   = 12 * time.Second
	tripUpdatesTTL         = 20 * time.Second
	tripUpdatesSWRMaxAge   = 120 * time.Second
	resolvedCacheTTL       = 15 * time.Second
	viewportPrewarmBackoff = 15 * time.Second
	warmBBoxBackoff        = 5 * time.Minute
	maxTripUpdateBodyBytes = 64 << 20
)

var (
	rePlaceCodePrefix     = regexp.MustCompile(`(?i)^\s*(?:fermata|stop|staz\.?|stazione)\s*#?\d+\s*[-–:]?\s*`)
	reHashNumPrefix       = regexp.MustCompile(`^\s*#\d+\s*[-–:]?\s*`)
	reTrailingDirBin      = regexp.MustCompile(`(?i)\s*\((?:dir\.?|bin\.?)[^)]*\)\s*$`)
	reStopPolePrefix      = regexp.MustCompile(`(?i)^(?:fermata|stop|palina)\s+\d+\s*[-–:]?\s*`)
	rePza                 = regexp.MustCompile(`\bp za\b|\bpzza\b`)
	reCso                 = regexp.MustCompile(`\bc so\b`)
	reVle                 = regexp.MustCompile(`\bv le\b`)
	reLgo                 = regexp.MustCompile(`\bl go\b`)
	rePta                 = regexp.MustCompile(`\bp ta\b`)
	reStaz                = regexp.MustCompile(`\bstaz\b`)
	reSan                 = regexp.MustCompile(`\bs\b`)
	reMultiSpace          = regexp.MustCompile(`\s+`)
	reIntercityCoach      = regexp.MustCompile(`(?i)flixbus|itabus|marinobus|blablabus|eurolines|regiojet|alsa|ouibus|megabus|sindbad`)
	reHyphenTrainNum      = regexp.MustCompile(`-([1-9]\d{1,4})-`)
	reSNCFTrainNum        = regexp.MustCompile(`(?i)^OCESN([1-9]\d{2,4})[A-Z]`)
	reDigitsRun           = regexp.MustCompile(`\d+`)
	reRailCategoryOnly    = regexp.MustCompile(`(?i)^(FR|FA|FB|IC|ICN|EC|EN|ITALO)$`)
	reRailBrandPrefix     = regexp.MustCompile(`(?i)^(RV|FR|FA|FB|IC|ICN|EC|EN|SFM|REG|R|TGV|INOUI|OUIGO|LYRIA|ITALO|TER|ICE)$`)
	reRailGenericCategory = regexp.MustCompile(`(?i)^(?:TRAIN|REG|R|TRENO)$`)
	reMajorRailHub        = regexp.MustCompile(`(?i)\b(PORTA\s*NUOVA|PORTA\s*SUSA|CENTRALE|TERMINI|TIBURTINA|PORTA\s*GARIBALDI|CADORNA|SANTA\s*MARIA\s*NOVELLA|S\.?\s*M\.?\s*N\.?|SANTA\s*LUCIA|S\.?\s*LUCIA|MESTRE|BRIGNOLE|PIAZZA\s*PRINCIPE|P\.?\s*PRINCIPE|CAMPO\s*DI\s*MARTE|ROGOREDO|LAMBRATE|BOVISA|OERLIKON|HAUPTBAHNHOF|HBF|GARE\s+DU\s+NORD|GARE\s+DE\s+LYON|MONTPARNASSE|SAINT-LAZARE)\b`)
	reTrackNum            = regexp.MustCompile(`(\d{1,2})`)
	reStationSuffix       = regexp.MustCompile(`(?i):(?:station|platform:.*|p:.*)$`)
	rePlatformSubStop     = regexp.MustCompile(`(?i):(?:platform:|p:)`)
	reStationWrapperStop  = regexp.MustCompile(`(?i):station$`)
	rePlatformNumExtract  = regexp.MustCompile(`(?i):(?:platform|p):([A-Za-z0-9]+)`)
	reNTVMultiLeg         = regexp.MustCompile(`(?i)^NTV-\d{3,5}-\d{3,5}(?:-|$)`)
	reStripOperatorPrefix = regexp.MustCompile(`(?i)^(GTT|ATM|ATAC|TRENITALIA|ITALO)\s+`)
	reTrainFeedHint       = regexp.MustCompile(`(?i)train|rail|ferrovie|stazione|rfi`)
	reTrainStationName    = regexp.MustCompile(`(?i)^(?:STAZIONE\s+|STAZ\.\s+|TORINO\s+PORTA|MILANO\s+CENTRALE|ROMA\s+TERMINI|FIRENZE\s+S\.M)`)
	reEuroForeignFeed     = regexp.MustCompile(`^(?:fr-|de-|be-|es-)`)
	reForeignRailQuery    = regexp.MustCompile(`(?i)^(?:sncf|france|db|renfe|sncb)$`)
	reMetroDescHint       = regexp.MustCompile(`(?i)metro|stazione|fs|rail`)
	reOnly3to5Digits      = regexp.MustCompile(`^\d{3,5}$`)
	reOnly3to6Digits      = regexp.MustCompile(`^\d{3,6}$`)
	reSplitArrowDash      = regexp.MustCompile(`\s*[-–→/]\s*`)
	reSNCFOuigo           = regexp.MustCompile(`(?i)OCEOUIGO`)
	reSNCFTgv             = regexp.MustCompile(`(?i)OCETGV\s*INOUI`)
	reSNCFLyria           = regexp.MustCompile(`(?i)OCELyria`)
	reSNCFIce             = regexp.MustCompile(`(?i)OCEICE`)
	reSNCFIcn             = regexp.MustCompile(`(?i)OCEINTERCITES\s+de\s+nuit`)
	reSNCFIc              = regexp.MustCompile(`(?i)OCEINTERCITES`)
	reSNCFTrain           = regexp.MustCompile(`(?i)OCETrain`)
	reCleanRailParens     = regexp.MustCompile(`\s*\([^)]*\)\s*$`)
	reCleanRailSep        = regexp.MustCompile(`[·•|].*$`)
	reCleanSanta          = regexp.MustCompile(`\b(?:santa|sant|san|s)\b`)
	reCleanCentrale       = regexp.MustCompile(`\bc\s+le\b`)
	reCleanPorta          = regexp.MustCompile(`\bp\s+ta\b`)
	reMetroBasePrefix     = regexp.MustCompile(`^(?:metro|stazione|fermata\s+\d+|m\d+)\s+`)
	reMetroBaseSuffix     = regexp.MustCompile(`\s+(?:metro|m\d+|fs|rf|cap)$`)
	reMetroNamePrefix     = regexp.MustCompile(`(?i)^METRO\b`)
	reBinPrefix           = regexp.MustCompile(`(?i)^bin`)
)

// Compile-time assertions that *Service implements workers.ScheduleSynthesizer and poi.OptionalTransitSearcher.
var (
	_ workers.ScheduleSynthesizer = (*Service)(nil)
	_ poi.OptionalTransitSearcher = (*Service)(nil)
)

// ServiceOptions configures a Service instance.
type ServiceOptions struct {
	MaxStaticFeeds       int
	StaticTTL            time.Duration
	HTTPClient           *http.Client
	SQLiteStore          *gtfspkg.SQLiteStore
	ZipLoader            *gtfspkg.ZipLoader
	FlightEnrichment     *poi.FlightEnrichmentService
	ShipEnrichment       *poi.ShipEnrichmentService
	RouteGeometry        *RouteGeometryService
	Viaggiatreno         *ViaggiatrenoService
	AllowViaggiatreno    *bool
	AllowNetworkGeometry *bool
	CacheDir             string
	DiskCacheEnabled     *bool
	CoverageBoxes        []config.CoverageBoxEntry
}

// TripStatusOptions provides optional display/timing hints when resolving a trip's live/scheduled status.
type TripStatusOptions struct {
	StopID          string
	Line            string
	Destination     string
	ScheduledTimeMs *int64
	RealTimeMs      *int64
	DelaySec        *int
	IsCancelled     bool
	IsPassed        bool
	PlatformLabel   string
}

// TripStatusResult bundles a synthetic or live VehicleRecord with its full VehicleRouteDetails.
type TripStatusResult struct {
	Vehicle models.VehicleRecord       `json:"vehicle"`
	Route   models.VehicleRouteDetails `json:"route"`
}

// StopsBoundsResult wraps bounding-box stop pins with partial-timeout and truncation flags.
type StopsBoundsResult struct {
	Stops     []models.MapStopPin `json:"stops"`
	Partial   bool                `json:"partial"`
	Truncated bool                `json:"truncated"`
}

// LineTimetableOptions controls optional stop filtering and clock overrides for GetLineTimetable.
type LineTimetableOptions struct {
	StopID   string
	StopName string
	Lat      *float64
	Lon      *float64
	NowMs    *int64
}

// StopArrivalsOptions configures stop arrival board lookup and sibling-stop expansion.
type StopArrivalsOptions struct {
	FeedID          string
	Lat             *float64
	Lon             *float64
	Name            string
	IncludeSiblings *bool
}

// TransitQueryOptions configures A->B multi-leg transit routing.
type TransitQueryOptions struct {
	RailOnly   bool
	MaxOptions int
	ArriveByMs *int64
}

// PlatformAccessEstimate summarizes indoor platform entry/exit or concourse transfer penalties.
type PlatformAccessEstimate struct {
	ExtraDurationSec int    `json:"extraDurationSec"`
	ExtraDistanceM   int    `json:"extraDistanceM"`
	Source           string `json:"source"`
	Note             string `json:"note,omitempty"`
}

type cachedTripUpdateStop struct {
	stopID        string
	sequence      *int
	arrivalTimeMs *int64
	delaySec      *int
	isSkipped     bool
}

type cachedTripUpdateEntry struct {
	tripID      string
	routeID     string
	isCancelled bool
	stopUpdates []cachedTripUpdateStop
	delaySec    *int
}

type cachedTripUpdatesFeed struct {
	byTripId    map[string]*cachedTripUpdateEntry
	byVehicleId map[string]*cachedTripUpdateEntry
	byStopId    map[string][]tripUpdateStopMatch
	fetchedAt   int64
}

type tripUpdateStopMatch struct {
	entry   *cachedTripUpdateEntry
	stopIdx int
}

type staticStopTimeEntry struct {
	stopID     string
	sequence   int
	arrivalSec *int
}

type staticStopArrivalEntry struct {
	sec int
	seq *int
}

type cachedStopSchedule struct {
	createdAt int64
	byTrip    map[string]staticStopArrivalEntry
}

type cachedResolvedRoute struct {
	data      models.VehicleRouteDetails
	expiresAt int64
}

type cachedStopsBBox struct {
	data      []models.MapStopPin
	truncated bool
	expiresAt int64
}

type cachedStopArrivals struct {
	data      models.StopArrivalsResponse
	expiresAt int64
}

type cachedVehicleSnap struct {
	vehicle   models.VehicleRecord
	expiresAt int64
}

type staticFlight struct {
	done chan struct{}
	idx  *gtfspkg.CompactGtfsIndex
}

type tripUpdatesFlight struct {
	done chan struct{}
	feed *cachedTripUpdatesFeed
}

type stopTimesFlight struct {
	done chan struct{}
	rows []staticStopTimeEntry
}

type stopScheduleFlight struct {
	done chan struct{}
	data map[string]map[string]staticStopArrivalEntry
}

type metroStopsFlight struct {
	done chan struct{}
}

// boundedLRU is a concurrency-safe bounded LRU map.
type boundedLRU[K comparable, V any] struct {
	mu      sync.Mutex
	maxSize int
	items   map[K]*list.Element
	order   *list.List
}

type lruKV[K comparable, V any] struct {
	key K
	val V
}

func newBoundedLRU[K comparable, V any](maxSize int) *boundedLRU[K, V] {
	if maxSize <= 0 {
		maxSize = 64
	}
	return &boundedLRU[K, V]{
		maxSize: maxSize,
		items:   make(map[K]*list.Element, maxSize),
		order:   list.New(),
	}
}

func (c *boundedLRU[K, V]) Get(key K) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	elem, ok := c.items[key]
	if !ok {
		var zero V
		return zero, false
	}
	c.order.MoveToFront(elem)
	return elem.Value.(*lruKV[K, V]).val, true
}

func (c *boundedLRU[K, V]) Peek(key K) (V, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	elem, ok := c.items[key]
	if !ok {
		var zero V
		return zero, false
	}
	return elem.Value.(*lruKV[K, V]).val, true
}

func (c *boundedLRU[K, V]) Has(key K) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	_, ok := c.items[key]
	return ok
}

func (c *boundedLRU[K, V]) Set(key K, val V) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if elem, ok := c.items[key]; ok {
		c.order.MoveToFront(elem)
		elem.Value.(*lruKV[K, V]).val = val
		return
	}
	for c.order.Len() >= c.maxSize {
		oldest := c.order.Back()
		if oldest == nil {
			break
		}
		c.order.Remove(oldest)
		delete(c.items, oldest.Value.(*lruKV[K, V]).key)
	}
	elem := c.order.PushFront(&lruKV[K, V]{key: key, val: val})
	c.items[key] = elem
}

func (c *boundedLRU[K, V]) Delete(key K) {
	c.mu.Lock()
	defer c.mu.Unlock()
	if elem, ok := c.items[key]; ok {
		c.order.Remove(elem)
		delete(c.items, key)
	}
}

func (c *boundedLRU[K, V]) DeletePrefix(prefix string, match func(K, string) bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	for k, elem := range c.items {
		if match(k, prefix) {
			c.order.Remove(elem)
			delete(c.items, k)
		}
	}
}

func (c *boundedLRU[K, V]) Clear() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.order.Init()
	c.items = make(map[K]*list.Element, c.maxSize)
}

func (c *boundedLRU[K, V]) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.items)
}

func (c *boundedLRU[K, V]) Entries() []lruKV[K, V] {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]lruKV[K, V], 0, len(c.items))
	for e := c.order.Front(); e != nil; e = e.Next() {
		out = append(out, *e.Value.(*lruKV[K, V]))
	}
	return out
}

func (c *boundedLRU[K, V]) Keys() []K {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]K, 0, len(c.items))
	for e := c.order.Front(); e != nil; e = e.Next() {
		out = append(out, e.Value.(*lruKV[K, V]).key)
	}
	return out
}

// Service implements transit route resolution, stop arrival boards, stop/route search,
// multi-leg transit itinerary planning, and GTFS static/realtime caching.
type Service struct {
	store      *store.SpatialStore
	httpClient *http.Client

	maxStaticFeeds int
	staticTTL      time.Duration
	batchHour      int
	batchTimezone  string

	sqliteStore      *gtfspkg.SQLiteStore
	zipLoader        *gtfspkg.ZipLoader
	flightEnrichment *poi.FlightEnrichmentService
	shipEnrichment   *poi.ShipEnrichmentService
	routeGeometry    *RouteGeometryService
	viaggiatreno     *ViaggiatrenoService

	allowViaggiatreno    bool
	allowNetworkGeometry bool
	diskCacheEnabled     bool

	mu                     sync.RWMutex
	feedsByID              map[string]*config.TransitFeedConfig
	coverageBoxes          []config.CoverageBoxEntry
	overlayFeedAliases     map[string]string
	liveProviders          map[string]workers.LiveRouteProviderFunc
	scheduledStopProviders map[string]workers.ScheduledStopProviderFunc
	scheduledTripProviders map[string]workers.ScheduledTripProviderFunc
	stopTypeOverrides      map[string]map[string]models.VehicleType

	staticCache               *boundedLRU[string, *gtfspkg.CompactGtfsIndex]
	tripUpdatesCache          *boundedLRU[string, *cachedTripUpdatesFeed]
	tripStopTimesCache        *boundedLRU[string, []staticStopTimeEntry]
	stopScheduleCache         *boundedLRU[string, cachedStopSchedule]
	resolvedCache             *boundedLRU[string, cachedResolvedRoute]
	stopsBBoxCache            *boundedLRU[string, cachedStopsBBox]
	stopArrivalsResponseCache *boundedLRU[string, cachedStopArrivals]
	tripVehicleSnapshotCache  *boundedLRU[string, cachedVehicleSnap]

	flightMu           sync.Mutex
	inFlightStatic     map[string]*staticFlight
	inFlightTU         map[string]*tripUpdatesFlight
	inFlightStopTimes  map[string]*stopTimesFlight
	inFlightStopSched  map[string]*stopScheduleFlight
	inFlightMetroStops map[string]*metroStopsFlight
	viewportPrewarmAt  map[string]int64
	warmingBBoxFeeds   map[string]int64
	zipBuildSem        chan struct{}

	bgMu                  sync.Mutex
	bgStopCh              chan struct{}
	bgRunning             bool
	nightlyBatchRunning   bool
	lastNightlyBatchDateK string
}

// NewService constructs a Service wired to store, initial transit feeds, and optional sub-services.
func NewService(st *store.SpatialStore, feeds []*config.TransitFeedConfig, opts ...ServiceOptions) *Service {
	var opt ServiceOptions
	if len(opts) > 0 {
		opt = opts[0]
	}

	maxStatic := opt.MaxStaticFeeds
	if maxStatic <= 0 {
		maxStatic = 2
		if raw := strings.TrimSpace(os.Getenv("GTFS_MAX_STATIC_FEEDS")); raw != "" {
			if n, err := strconv.Atoi(raw); err == nil && n >= 1 {
				maxStatic = n
			}
		}
	}

	staticTTL := opt.StaticTTL
	if staticTTL <= 0 {
		staticTTL = defaultStaticTTL
		if raw := strings.TrimSpace(os.Getenv("GTFS_STATIC_TTL_MS")); raw != "" {
			if ms, err := strconv.ParseInt(raw, 10, 64); err == nil && ms >= 60_000 {
				staticTTL = time.Duration(ms) * time.Millisecond
			}
		}
	}

	batchHour := 2
	if raw := strings.TrimSpace(os.Getenv("GTFS_BATCH_HOUR")); raw != "" {
		if h, err := strconv.Atoi(raw); err == nil {
			if h < 0 {
				h = 0
			} else if h > 23 {
				h = 23
			}
			batchHour = h
		}
	}
	batchTZ := strings.TrimSpace(os.Getenv("GTFS_BATCH_TIMEZONE"))
	if batchTZ == "" {
		batchTZ = "Europe/Rome"
	}

	httpClient := opt.HTTPClient
	if httpClient == nil {
		httpClient = &http.Client{
			Transport: &http.Transport{
				MaxIdleConns:        64,
				MaxIdleConnsPerHost: 12,
				IdleConnTimeout:     60 * time.Second,
			},
		}
	}

	diskEnabled := os.Getenv("GTFS_DISK_CACHE") != "false" && os.Getenv("GTFS_SQLITE_ENABLED") != "false"
	if opt.DiskCacheEnabled != nil {
		diskEnabled = *opt.DiskCacheEnabled
	}

	zipLoader := opt.ZipLoader
	if zipLoader == nil {
		zipLoader = gtfspkg.NewZipLoader(gtfspkg.ZipLoaderOptions{
			CacheDir:         opt.CacheDir,
			DisableDiskCache: !diskEnabled,
			HTTPClient:       httpClient,
		})
	}

	sqliteStore := opt.SQLiteStore
	if sqliteStore == nil {
		sqEnabled := diskEnabled
		sqliteStore = gtfspkg.NewSQLiteStore(gtfspkg.SQLiteStoreOptions{
			CacheDir:  opt.CacheDir,
			Enabled:   &sqEnabled,
			ZipLoader: zipLoader,
		})
	}

	flightEnrich := opt.FlightEnrichment
	if flightEnrich == nil {
		flightEnrich = poi.NewFlightEnrichmentService()
	}
	shipEnrich := opt.ShipEnrichment
	if shipEnrich == nil {
		shipEnrich = poi.NewShipEnrichmentService()
	}
	routeGeom := opt.RouteGeometry
	if routeGeom == nil {
		routeGeom = NewRouteGeometryService()
	}
	vtSvc := opt.Viaggiatreno
	if vtSvc == nil {
		vtSvc = NewViaggiatrenoService()
	}

	allowVT := true
	if opt.AllowViaggiatreno != nil {
		allowVT = *opt.AllowViaggiatreno
	}
	allowNetGeom := true
	if opt.AllowNetworkGeometry != nil {
		allowNetGeom = *opt.AllowNetworkGeometry
	}

	s := &Service{
		store:                     st,
		httpClient:                httpClient,
		maxStaticFeeds:            maxStatic,
		staticTTL:                 staticTTL,
		batchHour:                 batchHour,
		batchTimezone:             batchTZ,
		sqliteStore:               sqliteStore,
		zipLoader:                 zipLoader,
		flightEnrichment:          flightEnrich,
		shipEnrichment:            shipEnrich,
		routeGeometry:             routeGeom,
		viaggiatreno:              vtSvc,
		allowViaggiatreno:         allowVT,
		allowNetworkGeometry:      allowNetGeom,
		diskCacheEnabled:          diskEnabled,
		feedsByID:                 make(map[string]*config.TransitFeedConfig, len(feeds)+8),
		coverageBoxes:             append([]config.CoverageBoxEntry(nil), opt.CoverageBoxes...),
		overlayFeedAliases:        make(map[string]string),
		liveProviders:             make(map[string]workers.LiveRouteProviderFunc),
		scheduledStopProviders:    make(map[string]workers.ScheduledStopProviderFunc),
		scheduledTripProviders:    make(map[string]workers.ScheduledTripProviderFunc),
		stopTypeOverrides:         make(map[string]map[string]models.VehicleType),
		staticCache:               newBoundedLRU[string, *gtfspkg.CompactGtfsIndex](maxStatic),
		tripUpdatesCache:          newBoundedLRU[string, *cachedTripUpdatesFeed](10),
		tripStopTimesCache:        newBoundedLRU[string, []staticStopTimeEntry](5000),
		stopScheduleCache:         newBoundedLRU[string, cachedStopSchedule](300),
		resolvedCache:             newBoundedLRU[string, cachedResolvedRoute](150),
		stopsBBoxCache:            newBoundedLRU[string, cachedStopsBBox](120),
		stopArrivalsResponseCache: newBoundedLRU[string, cachedStopArrivals](80),
		tripVehicleSnapshotCache:  newBoundedLRU[string, cachedVehicleSnap](150),
		inFlightStatic:            make(map[string]*staticFlight),
		inFlightTU:                make(map[string]*tripUpdatesFlight),
		inFlightStopTimes:         make(map[string]*stopTimesFlight),
		inFlightStopSched:         make(map[string]*stopScheduleFlight),
		inFlightMetroStops:        make(map[string]*metroStopsFlight),
		viewportPrewarmAt:         make(map[string]int64),
		warmingBBoxFeeds:          make(map[string]int64),
		zipBuildSem:               make(chan struct{}, 1),
	}
	s.RegisterFeeds(feeds)
	return s
}

// RegisterFeeds registers or updates transit feed configurations and coverage boxes.
func (s *Service) RegisterFeeds(feeds []*config.TransitFeedConfig) {
	if len(feeds) == 0 {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, f := range feeds {
		if f == nil || f.ID == "" {
			continue
		}
		s.feedsByID[f.ID] = f
		if f.Schedule != nil && f.Schedule.OverlayFeedID != "" {
			s.overlayFeedAliases[f.ID] = f.Schedule.OverlayFeedID
		}
		if f.CoverageBBox != nil {
			updated := false
			for i := range s.coverageBoxes {
				if s.coverageBoxes[i].FeedID == f.ID {
					s.coverageBoxes[i].BBox = *f.CoverageBBox
					updated = true
					break
				}
			}
			if !updated {
				s.coverageBoxes = append(s.coverageBoxes, config.CoverageBoxEntry{
					FeedID: f.ID,
					BBox:   *f.CoverageBBox,
				})
			}
		}
	}
}

// RegisterLiveRouteProvider registers a custom live route resolver for sourceID (e.g. TfL or ScheduleWorker).
func (s *Service) RegisterLiveRouteProvider(sourceID string, provider workers.LiveRouteProviderFunc) {
	if sourceID == "" || provider == nil {
		return
	}
	s.mu.Lock()
	s.liveProviders[sourceID] = provider
	s.mu.Unlock()
}

// RegisterScheduledStopProvider registers a scheduled stop departure provider for sourceID.
func (s *Service) RegisterScheduledStopProvider(sourceID string, provider workers.ScheduledStopProviderFunc) {
	if sourceID == "" || provider == nil {
		return
	}
	s.mu.Lock()
	s.scheduledStopProviders[sourceID] = provider
	s.mu.Unlock()
}

// RegisterScheduledTripProvider registers a scheduled trip stop-sequence provider for sourceID.
func (s *Service) RegisterScheduledTripProvider(sourceID string, provider workers.ScheduledTripProviderFunc) {
	if sourceID == "" || provider == nil {
		return
	}
	s.mu.Lock()
	s.scheduledTripProviders[sourceID] = provider
	s.mu.Unlock()
}

// RegisterStopTypeOverrides registers per-stop VehicleType overrides (e.g. metro stops inside a multi-modal feed).
func (s *Service) RegisterStopTypeOverrides(feedID string, overrides map[string]models.VehicleType) {
	if feedID == "" || len(overrides) == 0 {
		return
	}
	copied := make(map[string]models.VehicleType, len(overrides))
	for k, v := range overrides {
		copied[k] = v
	}
	s.mu.Lock()
	s.stopTypeOverrides[feedID] = copied
	s.mu.Unlock()

	if idx, ok := s.staticCache.Peek(feedID); ok && idx != nil {
		applyStopTypeOverridesToIndex(idx, copied)
	}
}

// SeedStaticIndex satisfies workers.ScheduleSynthesizer, converting workers.CompactGtfsIndex to gtfs.CompactGtfsIndex.
func (s *Service) SeedStaticIndex(feedID string, index *workers.CompactGtfsIndex) {
	if feedID == "" || index == nil {
		return
	}
	converted := convertWorkersCompactIndex(index)
	s.SeedGtfsStaticIndex(feedID, converted)
}

// SeedGtfsStaticIndex seeds a pre-built gtfs.CompactGtfsIndex into the bounded static LRU cache.
func (s *Service) SeedGtfsStaticIndex(feedID string, index *gtfspkg.CompactGtfsIndex) {
	if feedID == "" || index == nil {
		return
	}
	if index.CreatedAt <= 0 {
		index.CreatedAt = time.Now().UnixMilli()
	}
	s.mu.RLock()
	overrides := s.stopTypeOverrides[feedID]
	s.mu.RUnlock()
	if len(overrides) > 0 {
		applyStopTypeOverridesToIndex(index, overrides)
	}
	s.staticCache.Set(feedID, index)
}

func applyStopTypeOverridesToIndex(idx *gtfspkg.CompactGtfsIndex, overrides map[string]models.VehicleType) {
	if idx == nil || len(overrides) == 0 {
		return
	}
	if idx.MetroStopIDs == nil {
		idx.MetroStopIDs = make(map[string]struct{})
	}
	for sid, vType := range overrides {
		if vType == models.VehicleMetro {
			idx.MetroStopIDs[sid] = struct{}{}
		}
	}
}

func convertWorkersCompactIndex(w *workers.CompactGtfsIndex) *gtfspkg.CompactGtfsIndex {
	routes := make(map[string]gtfspkg.GtfsRouteMeta, len(w.Routes))
	for k, v := range w.Routes {
		routes[k] = gtfspkg.GtfsRouteMeta{
			ShortName:  v.ShortName,
			LongName:   v.LongName,
			RouteType:  v.RouteType,
			RouteColor: v.RouteColor,
		}
	}
	stops := make(map[string]gtfspkg.GtfsStopMeta, len(w.Stops))
	for k, v := range w.Stops {
		stops[k] = gtfspkg.GtfsStopMeta{
			Name:          v.Name,
			Code:          v.Code,
			Desc:          v.Desc,
			Lat:           v.Lat,
			Lon:           v.Lon,
			LocationType:  v.LocationType,
			ParentStation: v.ParentStation,
			PlatformCode:  v.PlatformCode,
			LevelID:       v.LevelID,
		}
	}
	trips := make(map[string]gtfspkg.GtfsTripMeta, len(w.Trips))
	for k, v := range w.Trips {
		trips[k] = gtfspkg.GtfsTripMeta{
			RouteID:     v.RouteID,
			Headsign:    v.Headsign,
			ShapeID:     v.ShapeID,
			DirectionID: v.DirectionID,
			ServiceID:   v.ServiceID,
		}
	}
	fallbacks := make(map[string]gtfspkg.GtfsTripMeta, len(w.RouteFallbackTrips))
	for k, v := range w.RouteFallbackTrips {
		fallbacks[k] = gtfspkg.GtfsTripMeta{
			RouteID:     v.RouteID,
			Headsign:    v.Headsign,
			ShapeID:     v.ShapeID,
			DirectionID: v.DirectionID,
			ServiceID:   v.ServiceID,
		}
	}
	cal := make(map[string]gtfspkg.GtfsCalendarEntry, len(w.Calendar))
	for k, v := range w.Calendar {
		cal[k] = gtfspkg.GtfsCalendarEntry{
			Days:      v.Days,
			StartDate: v.StartDate,
			EndDate:   v.EndDate,
		}
	}
	calDates := make(map[string][]gtfspkg.GtfsCalendarDateEntry, len(w.CalendarDates))
	for k, list := range w.CalendarDates {
		outList := make([]gtfspkg.GtfsCalendarDateEntry, len(list))
		for i, item := range list {
			outList[i] = gtfspkg.GtfsCalendarDateEntry{
				Date:          item.Date,
				ExceptionType: item.ExceptionType,
			}
		}
		calDates[k] = outList
	}
	createdAt := w.CreatedAt
	if createdAt <= 0 {
		createdAt = time.Now().UnixMilli()
	}
	return &gtfspkg.CompactGtfsIndex{
		Routes:             routes,
		Stops:              stops,
		Trips:              trips,
		RouteFallbackTrips: fallbacks,
		Shapes:             w.Shapes,
		AgencyTimezone:     w.AgencyTimezone,
		Calendar:           cal,
		CalendarDates:      calDates,
		HasMetroRoutes:     w.HasMetroRoutes,
		CreatedAt:          createdAt,
	}
}

// GetCacheSizes returns the current sizes of staticFeeds, tripUpdates, resolved, and stopsBBox caches.
func (s *Service) GetCacheSizes() map[string]int {
	return map[string]int{
		"staticFeeds": s.staticCache.Len(),
		"tripUpdates": s.tripUpdatesCache.Len(),
		"resolved":    s.resolvedCache.Len(),
		"stopsBBox":   s.stopsBBoxCache.Len(),
	}
}

// PrewarmFeeds downloads and indexes static GTFS feeds into SQLite (or RAM) with bounded concurrency.
func (s *Service) PrewarmFeeds(ctx context.Context, feedIDs []string, concurrency int) {
	if ctx == nil {
		ctx = context.Background()
	}
	if !s.diskCacheEnabled {
		return
	}
	if s.sqliteStore != nil {
		go s.sqliteStore.CleanupObsoleteFiles()
	}
	if concurrency <= 0 {
		concurrency = 1
	}

	var envList []string
	if raw := strings.TrimSpace(os.Getenv("GTFS_PREWARM_FEEDS")); raw != "" {
		for _, part := range strings.Split(raw, ",") {
			if t := strings.TrimSpace(part); t != "" {
				envList = append(envList, t)
			}
		}
	}

	explicitIDs := feedIDs
	if len(explicitIDs) == 0 && len(envList) > 0 {
		explicitIDs = envList
	}

	prioritySet := make(map[string]struct{}, len(gtfspkg.PriorityPrewarmFeedIDs))
	for _, id := range gtfspkg.PriorityPrewarmFeedIDs {
		prioritySet[id] = struct{}{}
	}

	prewarmAll := os.Getenv("GTFS_PREWARM_ALL") == "true"

	s.mu.RLock()
	var targets []*config.TransitFeedConfig
	if len(explicitIDs) > 0 {
		for _, id := range explicitIDs {
			if cfg := s.feedsByID[id]; cfg != nil && cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(cfg.StaticGTFSURL) {
				targets = append(targets, cfg)
			}
		}
	} else if prewarmAll {
		for _, cfg := range s.feedsByID {
			if cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(cfg.StaticGTFSURL) {
				targets = append(targets, cfg)
			}
		}
		sort.SliceStable(targets, func(i, j int) bool {
			rank := func(c *config.TransitFeedConfig) int {
				if _, ok := prioritySet[c.ID]; ok {
					return 0
				}
				if strings.EqualFold(c.Country, "IT") {
					return 1
				}
				return 2
			}
			ri, rj := rank(targets[i]), rank(targets[j])
			if ri != rj {
				return ri < rj
			}
			return targets[i].ID < targets[j].ID
		})
	} else {
		for _, id := range gtfspkg.PriorityPrewarmFeedIDs {
			if cfg := s.feedsByID[id]; cfg != nil && cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(cfg.StaticGTFSURL) {
				targets = append(targets, cfg)
			}
		}
	}
	s.mu.RUnlock()

	if len(targets) == 0 {
		return
	}

	workerCount := concurrency
	if workerCount > len(targets) {
		workerCount = len(targets)
	}
	ch := make(chan *config.TransitFeedConfig, len(targets))
	for _, t := range targets {
		ch <- t
	}
	close(ch)

	runOne := func(cfg *config.TransitFeedConfig) {
		if ctx.Err() != nil {
			return
		}
		if s.sqliteStore != nil && s.sqliteStore.Enabled() {
			if !s.sqliteStore.HasDatabase(cfg.ID, cfg.StaticGTFSURL) {
				files, err := s.zipLoader.FetchSelectiveZipEntries(ctx, cfg.StaticGTFSURL, gtfspkg.StaticGTFSFiles, cfg.Headers, 45*time.Second)
				if err == nil && len(files) > 0 {
					built := gtfspkg.BuildCompactGtfsIndex(files)
					if len(built.Stops) > 0 && len(built.Trips) > 0 {
						_ = s.sqliteStore.SaveCompactIndex(ctx, cfg.ID, cfg.StaticGTFSURL, built, false)
					}
				}
			}
			if s.sqliteStore.HasDatabase(cfg.ID, cfg.StaticGTFSURL) {
				_, _ = s.sqliteStore.EnsureStopTimesIndexed(ctx, cfg.ID, cfg.StaticGTFSURL, cfg.Headers, false)
			}
			return
		}
		_, _ = s.loadStaticIndex(ctx, cfg)
	}

	var wg sync.WaitGroup
	for i := 0; i < workerCount; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for cfg := range ch {
				runOne(cfg)
			}
		}()
	}
	wg.Wait()
}

// RunNightlyGtfsBatch refreshes static GTFS SQLite caches sequentially and purges stale files.
func (s *Service) RunNightlyGtfsBatch(ctx context.Context, feedIDs []string) (refreshed, failed, cleanedFiles int) {
	if ctx == nil {
		ctx = context.Background()
	}
	if !s.diskCacheEnabled {
		return 0, 0, 0
	}
	s.bgMu.Lock()
	if s.nightlyBatchRunning {
		s.bgMu.Unlock()
		return 0, 0, 0
	}
	s.nightlyBatchRunning = true
	s.bgMu.Unlock()
	defer func() {
		s.bgMu.Lock()
		s.nightlyBatchRunning = false
		s.bgMu.Unlock()
	}()

	prioritySet := make(map[string]struct{}, len(gtfspkg.PriorityPrewarmFeedIDs))
	for _, id := range gtfspkg.PriorityPrewarmFeedIDs {
		prioritySet[id] = struct{}{}
	}
	refreshAll := os.Getenv("GTFS_NIGHTLY_ALL") == "true"

	s.mu.RLock()
	var candidates []*config.TransitFeedConfig
	if len(feedIDs) > 0 {
		for _, id := range feedIDs {
			if cfg := s.feedsByID[id]; cfg != nil {
				candidates = append(candidates, cfg)
			}
		}
	} else {
		for _, cfg := range s.feedsByID {
			_, isPrio := prioritySet[cfg.ID]
			if refreshAll || isPrio || strings.EqualFold(cfg.Country, "IT") {
				candidates = append(candidates, cfg)
			}
		}
		sort.SliceStable(candidates, func(i, j int) bool {
			rank := func(c *config.TransitFeedConfig) int {
				if _, ok := prioritySet[c.ID]; ok {
					return 0
				}
				if strings.EqualFold(c.Country, "IT") {
					return 1
				}
				return 2
			}
			ri, rj := rank(candidates[i]), rank(candidates[j])
			if ri != rj {
				return ri < rj
			}
			return candidates[i].ID < candidates[j].ID
		})
	}
	s.mu.RUnlock()

	seenURLs := make(map[string]struct{}, len(candidates))
	var targets []*config.TransitFeedConfig
	for _, cfg := range candidates {
		if cfg.StaticGTFSURL == "" || isPlaceholderLocalURL(cfg.StaticGTFSURL) {
			continue
		}
		if _, dup := seenURLs[cfg.StaticGTFSURL]; dup {
			continue
		}
		seenURLs[cfg.StaticGTFSURL] = struct{}{}
		targets = append(targets, cfg)
	}

	for _, cfg := range targets {
		if ctx.Err() != nil {
			break
		}
		files, err := s.zipLoader.FetchSelectiveZipEntriesFresh(ctx, cfg.StaticGTFSURL, gtfspkg.StaticGTFSFiles, cfg.Headers, 35*time.Second)
		if err != nil || len(files) == 0 {
			failed++
		} else {
			built := gtfspkg.BuildCompactGtfsIndex(files)
			if len(built.Stops) == 0 || len(built.Trips) == 0 {
				failed++
			} else {
				okSave := true
				if s.sqliteStore != nil && s.sqliteStore.Enabled() {
					if err := s.sqliteStore.SaveCompactIndex(ctx, cfg.ID, cfg.StaticGTFSURL, built, true); err != nil {
						okSave = false
					} else {
						_, _ = s.sqliteStore.EnsureStopTimesIndexed(ctx, cfg.ID, cfg.StaticGTFSURL, cfg.Headers, true)
					}
				}
				if okSave {
					if (s.sqliteStore == nil || !s.sqliteStore.Enabled()) && s.staticCache.Len() < s.maxStaticFeeds {
						if _, isPrio := prioritySet[cfg.ID]; isPrio {
							s.staticCache.Set(cfg.ID, built)
						}
					} else {
						s.staticCache.Delete(cfg.ID)
					}
					prefix := cfg.ID + ":"
					s.stopScheduleCache.DeletePrefix(prefix, strings.HasPrefix)
					s.tripStopTimesCache.DeletePrefix(prefix, strings.HasPrefix)
					refreshed++
				} else {
					failed++
				}
			}
		}

		select {
		case <-ctx.Done():
		case <-time.After(250 * time.Millisecond):
		}
	}

	s.resolvedCache.Clear()
	s.stopsBBoxCache.Clear()
	s.stopArrivalsResponseCache.Clear()

	if s.sqliteStore != nil {
		cleanedFiles = s.sqliteStore.CleanupObsoleteFiles()
	}
	return refreshed, failed, cleanedFiles
}

func (s *Service) currentBatchSlot() (string, int) {
	loc, err := time.LoadLocation(s.batchTimezone)
	if err != nil {
		loc = time.FixedZone("UTC+1", 3600)
	}
	now := time.Now().In(loc)
	return now.Format("2006-01-02"), now.Hour()
}

// StartBackgroundCacheRefresh starts the 5-minute scheduler triggering the nightly GTFS batch at GTFS_BATCH_HOUR.
func (s *Service) StartBackgroundCacheRefresh() {
	if !s.diskCacheEnabled || os.Getenv("GTFS_EXTERNAL_CRON") == "true" {
		return
	}
	s.bgMu.Lock()
	if s.bgRunning {
		s.bgMu.Unlock()
		return
	}
	s.bgRunning = true
	stopCh := make(chan struct{})
	s.bgStopCh = stopCh
	s.bgMu.Unlock()

	go func() {
		ticker := time.NewTicker(5 * time.Minute)
		defer ticker.Stop()
		for {
			select {
			case <-stopCh:
				return
			case <-ticker.C:
				dateKey, hour := s.currentBatchSlot()
				s.bgMu.Lock()
				shouldRun := hour == s.batchHour && s.lastNightlyBatchDateK != dateKey
				if shouldRun {
					s.lastNightlyBatchDateK = dateKey
				}
				s.bgMu.Unlock()
				if shouldRun {
					s.RunNightlyGtfsBatch(context.Background(), nil)
				}
			}
		}
	}()
}

// StopBackgroundCacheRefresh stops the background nightly cache refresh ticker.
func (s *Service) StopBackgroundCacheRefresh() {
	s.bgMu.Lock()
	if !s.bgRunning {
		s.bgMu.Unlock()
		return
	}
	s.bgRunning = false
	ch := s.bgStopCh
	s.bgStopCh = nil
	s.bgMu.Unlock()
	if ch != nil {
		close(ch)
	}
}

// WarmFeedsForBBox background-warms missing static GTFS feeds intersecting bbox.
func (s *Service) WarmFeedsForBBox(bbox models.BoundingBox) {
	if !s.diskCacheEnabled {
		return
	}
	now := time.Now().UnixMilli()
	candidates := s.discoverFeedsForBBox(bbox)
	var missing []string

	for _, fid := range candidates {
		cfg := s.getFeed(fid)
		if cfg == nil || cfg.StaticGTFSURL == "" || isPlaceholderLocalURL(cfg.StaticGTFSURL) {
			continue
		}
		if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(fid, cfg.StaticGTFSURL) {
			continue
		}
		if s.staticCache.Has(fid) {
			continue
		}
		s.flightMu.Lock()
		lastAttempt, ok := s.warmingBBoxFeeds[fid]
		if ok && now-lastAttempt < warmBBoxBackoff.Milliseconds() {
			s.flightMu.Unlock()
			continue
		}
		s.warmingBBoxFeeds[fid] = now
		if len(s.warmingBBoxFeeds) > 60 {
			for k, ts := range s.warmingBBoxFeeds {
				if now-ts >= warmBBoxBackoff.Milliseconds() {
					delete(s.warmingBBoxFeeds, k)
				}
			}
		}
		s.flightMu.Unlock()
		missing = append(missing, fid)
	}

	if len(missing) > 0 {
		if len(missing) > 2 {
			missing = missing[:2]
		}
		go s.PrewarmFeeds(context.Background(), missing, 1)
	}
}

// PrewarmViewport non-blockingly warms SQLite DB handles, TripUpdates, and stop_times indexes around (lat, lon).
func (s *Service) PrewarmViewport(lat, lon float64) {
	feedIDs := s.discoverFeedsForBBox(models.BoundingBox{
		MinLat: lat - 0.06,
		MaxLat: lat + 0.06,
		MinLon: lon - 0.06,
		MaxLon: lon + 0.06,
	})
	if len(feedIDs) == 0 {
		return
	}

	s.mu.RLock()
	sort.SliceStable(feedIDs, func(i, j int) bool {
		ci := s.feedsByID[feedIDs[i]]
		cj := s.feedsByID[feedIDs[j]]
		ti := 0
		if ci != nil && ci.DefaultType == models.VehicleTrain {
			ti = 1
		}
		tj := 0
		if cj != nil && cj.DefaultType == models.VehicleTrain {
			tj = 1
		}
		return ti < tj
	})
	s.mu.RUnlock()

	if len(feedIDs) > 4 {
		feedIDs = feedIDs[:4]
	}

	now := time.Now().UnixMilli()
	for _, fid := range feedIDs {
		s.flightMu.Lock()
		lastAt := s.viewportPrewarmAt[fid]
		if now-lastAt < viewportPrewarmBackoff.Milliseconds() {
			s.flightMu.Unlock()
			continue
		}
		s.viewportPrewarmAt[fid] = now
		s.flightMu.Unlock()

		cfg := s.getFeed(fid)
		if cfg == nil {
			continue
		}

		if cfg.ProviderType == "gtfs-rt" && cfg.TripUpdatesURL != "" {
			go func(c *config.TransitFeedConfig) {
				_, _ = s.loadTripUpdates(context.Background(), c)
			}(cfg)
		}

		if cfg.StaticGTFSURL != "" {
			if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(fid, cfg.StaticGTFSURL) {
				go func(id string, c *config.TransitFeedConfig) {
					_, _ = s.sqliteStore.GetDiagnostics(id)
					_, _ = s.sqliteStore.EnsureStopTimesIndexed(context.Background(), id, c.StaticGTFSURL, c.Headers, false)
				}(fid, cfg)
			} else if !s.staticCache.Has(fid) && !isPlaceholderLocalURL(cfg.StaticGTFSURL) {
				go func(c *config.TransitFeedConfig) {
					_, _ = s.loadStaticIndex(context.Background(), c)
				}(cfg)
			}
		}
	}
}

func (s *Service) getFeed(feedID string) *config.TransitFeedConfig {
	s.mu.RLock()
	cfg := s.feedsByID[feedID]
	s.mu.RUnlock()
	return cfg
}

func (s *Service) resolveOverlayFeedID(feedID string) string {
	if feedID == "" {
		return ""
	}
	s.mu.RLock()
	alias, ok := s.overlayFeedAliases[feedID]
	s.mu.RUnlock()
	if ok && alias != "" {
		return alias
	}
	return feedID
}

func (s *Service) discoverFeedsForBBox(bbox models.BoundingBox) []string {
	feedSet := make(map[string]struct{})

	s.mu.RLock()
	for _, feedID := range s.staticCache.Keys() {
		cfg := s.feedsByID[feedID]
		if cfg == nil {
			continue
		}
		if cfg.CoverageBBox == nil || geo.BBoxIntersects(bbox, *cfg.CoverageBBox) {
			feedSet[feedID] = struct{}{}
		}
	}
	for _, cov := range s.coverageBoxes {
		if _, exists := s.feedsByID[cov.FeedID]; exists && geo.BBoxIntersects(bbox, cov.BBox) {
			feedSet[cov.FeedID] = struct{}{}
		}
	}
	for feedID, cfg := range s.feedsByID {
		if cfg.CoverageBBox != nil && geo.BBoxIntersects(bbox, *cfg.CoverageBBox) {
			feedSet[feedID] = struct{}{}
		}
	}
	s.mu.RUnlock()

	if s.store != nil {
		pad := models.BoundingBox{
			MinLat: bbox.MinLat - 0.08,
			MaxLat: bbox.MaxLat + 0.08,
			MinLon: bbox.MinLon - 0.10,
			MaxLon: bbox.MaxLon + 0.10,
		}
		nearby := s.store.QueryBBox(pad, []models.VehicleType{
			models.VehicleBus,
			models.VehicleTram,
			models.VehicleMetro,
			models.VehicleTrain,
			models.VehicleShip,
		}, 400, "", false)
		s.mu.RLock()
		for _, v := range nearby {
			src := vehicleFeedSource(v)
			if _, ok := s.feedsByID[src]; ok {
				feedSet[src] = struct{}{}
			}
		}
		s.mu.RUnlock()
	}

	out := make([]string, 0, len(feedSet))
	for fid := range feedSet {
		out = append(out, fid)
	}
	sort.Strings(out)
	return out
}

func (s *Service) resolveStopVehicleType(
	feedID, stopID, stopName string,
	cfg *config.TransitFeedConfig,
	idx *gtfspkg.CompactGtfsIndex,
) models.VehicleType {
	baseID := canonicalStationBaseID(stopID)
	s.mu.RLock()
	overrides := s.stopTypeOverrides[feedID]
	s.mu.RUnlock()
	if overrides != nil {
		if ov, ok := overrides[stopID]; ok {
			return ov
		}
		if ov, ok := overrides[baseID]; ok {
			return ov
		}
	}
	if idx != nil && idx.MetroStopIDs != nil {
		if _, ok := idx.MetroStopIDs[stopID]; ok {
			return models.VehicleMetro
		}
		if _, ok := idx.MetroStopIDs[baseID]; ok {
			return models.VehicleMetro
		}
	}
	if feedID == "torino-gtt" && reMetroNamePrefix.MatchString(strings.TrimSpace(stopName)) {
		return models.VehicleMetro
	}
	if cfg != nil && cfg.DefaultType != "" {
		return cfg.DefaultType
	}
	return models.VehicleBus
}

// GetVehicleRoute resolves full route details, stops, live ETAs, and polyline shape for vehicleID.
func (s *Service) GetVehicleRoute(ctx context.Context, vehicleID string) (*models.VehicleRouteDetails, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if strings.HasPrefix(vehicleID, "trip:") {
		rest := vehicleID[5:]
		if colonIdx := strings.IndexByte(rest, ':'); colonIdx > 0 {
			res, err := s.GetTripStatus(ctx, rest[:colonIdx], rest[colonIdx+1:], TripStatusOptions{})
			if err != nil || res == nil {
				return nil, err
			}
			routeCopy := res.Route
			return &routeCopy, nil
		}
	}

	if s.store == nil {
		return nil, nil
	}
	vehicle, ok := s.store.Get(vehicleID)
	if !ok {
		return nil, nil
	}

	now := time.Now().UnixMilli()
	if cached, hit := s.resolvedCache.Get(vehicleID); hit && cached.expiresAt > now {
		data := cached.data
		data.Trail = s.store.GetTrail(vehicleID)
		return &data, nil
	}

	trail := s.store.GetTrail(vehicleID)
	if vehicle.Type == models.VehicleAircraft {
		enriched := s.flightEnrichment.BuildEnrichedFlightRoute(ctx, vehicle, trail)
		s.resolvedCache.Set(vehicleID, cachedResolvedRoute{
			data:      enriched,
			expiresAt: now + resolvedCacheTTL.Milliseconds(),
		})
		return &enriched, nil
	}

	feedID := vehicleFeedSource(vehicle)
	s.mu.RLock()
	customProvider := s.liveProviders[feedID]
	feedCfg := s.feedsByID[feedID]
	s.mu.RUnlock()

	if customProvider != nil {
		if provided := customProvider(vehicle, trail); provided != nil {
			backfillStopTimes(provided.AllStops, nil)
			backfillStopTimes(provided.PreviousStops, nil)
			backfillStopTimes(provided.UpcomingStops, nil)
			if provided.NextStop != nil {
				tmp := []models.RouteStopInfo{*provided.NextStop}
				backfillStopTimes(tmp, nil)
				provided.NextStop = &tmp[0]
			}
			s.resolvedCache.Set(vehicleID, cachedResolvedRoute{
				data:      *provided,
				expiresAt: now + resolvedCacheTTL.Milliseconds(),
			})
			return provided, nil
		}
	}

	hasStaticSeeded := s.staticCache.Has(feedID)
	hasSQLite := s.sqliteStore != nil && s.sqliteStore.Enabled() && feedCfg != nil && s.sqliteStore.HasDatabase(feedID, feedCfg.StaticGTFSURL)
	hasStaticURL := feedCfg != nil && feedCfg.StaticGTFSURL != ""

	if !hasStaticURL && !hasStaticSeeded && !hasSQLite {
		if vehicle.Type == models.VehicleShip {
			enriched := s.shipEnrichment.BuildEnrichedShipRoute(ctx, vehicle, trail)
			s.resolvedCache.Set(vehicleID, cachedResolvedRoute{
				data:      enriched,
				expiresAt: now + resolvedCacheTTL.Milliseconds(),
			})
			return &enriched, nil
		}
		fallback := buildTrailRoute(vehicle, trail)
		return &fallback, nil
	}

	if hasSQLite && !hasStaticSeeded {
		tuFeed := s.loadTripUpdatesWithTimeout(ctx, feedCfg, 1200*time.Millisecond)
		resolved := s.resolveGtfsRouteFromSQLite(ctx, vehicle, trail, tuFeed, feedID, feedCfg)
		if vehicle.Type == models.VehicleShip {
			resolved = s.shipEnrichment.EnrichExistingRoute(ctx, vehicle, resolved)
		}
		s.resolvedCache.Set(vehicleID, cachedResolvedRoute{
			data:      resolved,
			expiresAt: now + resolvedCacheTTL.Milliseconds(),
		})
		return &resolved, nil
	}

	var staticIdx *gtfspkg.CompactGtfsIndex
	var tuFeed *cachedTripUpdatesFeed
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		if feedCfg != nil {
			staticIdx, _ = s.loadStaticIndex(ctx, feedCfg)
		} else {
			staticIdx, _ = s.staticCache.Get(feedID)
		}
	}()
	go func() {
		defer wg.Done()
		if feedCfg != nil {
			tuFeed = s.loadTripUpdatesWithTimeout(ctx, feedCfg, 1200*time.Millisecond)
		}
	}()
	wg.Wait()

	if staticIdx == nil {
		if vehicle.Type == models.VehicleShip {
			enriched := s.shipEnrichment.BuildEnrichedShipRoute(ctx, vehicle, trail)
			s.resolvedCache.Set(vehicleID, cachedResolvedRoute{
				data:      enriched,
				expiresAt: now + resolvedCacheTTL.Milliseconds(),
			})
			return &enriched, nil
		}
		fallback := buildTrailRoute(vehicle, trail)
		return &fallback, nil
	}

	resolved := s.resolveGtfsRoute(ctx, vehicle, trail, staticIdx, tuFeed, feedID, feedCfg)
	if vehicle.Type == models.VehicleShip {
		resolved = s.shipEnrichment.EnrichExistingRoute(ctx, vehicle, resolved)
	}
	s.resolvedCache.Set(vehicleID, cachedResolvedRoute{
		data:      resolved,
		expiresAt: now + resolvedCacheTTL.Milliseconds(),
	})
	return &resolved, nil
}

// GetTripStatus resolves status and full stop-by-stop timeline for a scheduled, passed, or live trip.
func (s *Service) GetTripStatus(
	ctx context.Context,
	feedID, tripID string,
	opts TripStatusOptions,
) (*TripStatusResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if feedID == "" || tripID == "" {
		return nil, nil
	}

	if s.store != nil {
		allLive := s.store.QueryBBox(
			models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			[]models.VehicleType{models.VehicleTrain, models.VehicleMetro, models.VehicleTram, models.VehicleBus, models.VehicleShip},
			120_000,
			"",
			false,
		)
		for _, v := range allLive {
			if vehicleFeedSource(v) == feedID && v.Meta != nil && v.Meta.TripID == tripID {
				route, err := s.GetVehicleRoute(ctx, v.ID)
				if err == nil && route != nil {
					return &TripStatusResult{Vehicle: v, Route: *route}, nil
				}
			}
		}
	}

	syntheticID := "trip:" + feedID + ":" + tripID
	now := time.Now().UnixMilli()
	if cachedR, okR := s.resolvedCache.Get(syntheticID); okR && cachedR.expiresAt > now {
		if cachedV, okV := s.tripVehicleSnapshotCache.Get(syntheticID); okV && cachedV.expiresAt > now {
			return &TripStatusResult{Vehicle: cachedV.vehicle, Route: cachedR.data}, nil
		}
	}

	cfg := s.getFeed(feedID)
	if cfg == nil {
		return nil, nil
	}

	var idx *gtfspkg.CompactGtfsIndex
	var tuFeed *cachedTripUpdatesFeed
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		idx, _ = s.loadStaticIndex(ctx, cfg)
	}()
	go func() {
		defer wg.Done()
		tuFeed, _ = s.loadTripUpdates(ctx, cfg)
	}()
	wg.Wait()

	var tripMeta *gtfspkg.GtfsTripMeta
	var routeMeta *gtfspkg.GtfsRouteMeta
	if idx != nil {
		if tm, ok := idx.Trips[tripID]; ok {
			tripMeta = &tm
			if rm, okR := idx.Routes[tm.RouteID]; okR {
				routeMeta = &rm
			}
		}
	}

	var rawShort, longName string
	var routeTypePtr *int
	if routeMeta != nil {
		rawShort = routeMeta.ShortName
		longName = routeMeta.LongName
		routeTypePtr = routeMeta.RouteType
	}
	if opts.Line != "" {
		rawShort = opts.Line
	} else if rawShort == "" && tripMeta != nil {
		rawShort = tripMeta.RouteID
	}

	var classified *config.ClassificationResult
	if cfg.Classifier != nil {
		res := cfg.Classifier.Classify(rawShort, longName, routeTypePtr)
		classified = &res
	}

	lineLabel := rawShort
	if classified != nil && classified.CleanRoute != "" {
		lineLabel = classified.CleanRoute
	}
	if lineLabel == "" {
		lineLabel = "?"
	}

	isMetroRoute := routeTypePtr != nil && (*routeTypePtr == 1 || *routeTypePtr == 401 || *routeTypePtr == 402)
	resolvedType := cfg.DefaultType
	if isMetroRoute {
		resolvedType = models.VehicleMetro
	} else if classified != nil && classified.Type != "" {
		resolvedType = classified.Type
	}

	s.mu.RLock()
	_, hasTripProv := s.scheduledTripProviders[feedID]
	s.mu.RUnlock()

	var staticStops []staticStopTimeEntry
	if idx != nil && (hasTripProv || (cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(cfg.StaticGTFSURL)) || s.tripStopTimesCache.Has(feedID+":"+tripID)) {
		batch := s.loadBatchTripStopTimes(ctx, cfg, map[string]struct{}{tripID: {}})
		staticStops = batch[tripID]
	}

	var tuEntry *cachedTripUpdateEntry
	if tuFeed != nil {
		tuEntry = tuFeed.byTripId[tripID]
	}
	rtByStopID := make(map[string]cachedTripUpdateStop)
	rtBySeq := make(map[int]cachedTripUpdateStop)
	if tuEntry != nil {
		for _, stu := range tuEntry.stopUpdates {
			if stu.stopID != "" {
				if _, exists := rtByStopID[stu.stopID]; !exists {
					rtByStopID[stu.stopID] = stu
				}
			}
			if stu.sequence != nil {
				if _, exists := rtBySeq[*stu.sequence]; !exists {
					rtBySeq[*stu.sequence] = stu
				}
			}
		}
	}

	tz := ""
	if idx != nil {
		tz = idx.AgencyTimezone
	}
	dayInfo := gtfspkg.GetZonedDayInfo(tz, now)
	allStops := make([]models.RouteStopInfo, 0, len(staticStops))

	if len(staticStops) > 0 && idx != nil {
		for _, st := range staticStops {
			stopMeta, okS := idx.Stops[st.stopID]
			if !okS {
				continue
			}
			rt, hasRT := rtBySeq[st.sequence]
			if !hasRT {
				rt, hasRT = rtByStopID[st.stopID]
			}
			var effDelay *int
			if hasRT && rt.delaySec != nil {
				effDelay = rt.delaySec
			} else if tuEntry != nil && tuEntry.delaySec != nil {
				effDelay = tuEntry.delaySec
			} else {
				effDelay = opts.DelaySec
			}

			var schedMsPtr *int64
			if st.arrivalSec != nil {
				arrSec := *st.arrivalSec
				baseMid := dayInfo.MidnightEpochMs
				if arrSec >= 86_400 {
					yestDiff := math.Abs(float64(dayInfo.YesterdayMidnightEpochMs + int64(arrSec)*1000 - now))
					todayDiff := math.Abs(float64(dayInfo.MidnightEpochMs + int64(arrSec)*1000 - now))
					if yestDiff < todayDiff {
						baseMid = dayInfo.YesterdayMidnightEpochMs
					}
				}
				v := baseMid + int64(arrSec)*1000
				schedMsPtr = &v
			} else if hasRT && rt.arrivalTimeMs != nil && effDelay != nil {
				v := *rt.arrivalTimeMs - int64(*effDelay)*1000
				schedMsPtr = &v
			}

			var realTimeMsPtr *int64
			if hasRT && rt.arrivalTimeMs != nil {
				v := *rt.arrivalTimeMs
				realTimeMsPtr = &v
			} else if effDelay != nil && schedMsPtr != nil {
				v := *schedMsPtr + int64(*effDelay)*1000
				realTimeMsPtr = &v
			} else if schedMsPtr != nil {
				v := *schedMsPtr
				realTimeMsPtr = &v
			}

			arrMsPtr := realTimeMsPtr
			if arrMsPtr == nil {
				arrMsPtr = schedMsPtr
			}

			seqCopy := st.sequence
			allStops = append(allStops, models.RouteStopInfo{
				ID:              st.stopID,
				Code:            stopMeta.Code,
				Name:            stopMeta.Name,
				Lat:             stopMeta.Lat,
				Lon:             stopMeta.Lon,
				Sequence:        &seqCopy,
				ArrivalTimeMs:   arrMsPtr,
				ScheduledTimeMs: schedMsPtr,
				RealTimeMs:      realTimeMsPtr,
				DelaySec:        effDelay,
			})
		}
	} else if tuEntry != nil && len(tuEntry.stopUpdates) > 0 && idx != nil {
		for _, stu := range tuEntry.stopUpdates {
			stopMeta, okS := idx.Stops[stu.stopID]
			if !okS {
				continue
			}
			effDelay := stu.delaySec
			if effDelay == nil {
				effDelay = tuEntry.delaySec
			}
			if effDelay == nil {
				effDelay = opts.DelaySec
			}
			realTimeMsPtr := stu.arrivalTimeMs
			var schedMsPtr *int64
			if realTimeMsPtr != nil && effDelay != nil {
				v := *realTimeMsPtr - int64(*effDelay)*1000
				schedMsPtr = &v
			}
			allStops = append(allStops, models.RouteStopInfo{
				ID:              stu.stopID,
				Code:            stopMeta.Code,
				Name:            stopMeta.Name,
				Lat:             stopMeta.Lat,
				Lon:             stopMeta.Lon,
				Sequence:        stu.sequence,
				ArrivalTimeMs:   realTimeMsPtr,
				ScheduledTimeMs: schedMsPtr,
				RealTimeMs:      realTimeMsPtr,
				DelaySec:        effDelay,
			})
		}
	} else if opts.StopID != "" && idx != nil {
		if sm, okS := idx.Stops[opts.StopID]; okS {
			rt := opts.RealTimeMs
			if rt == nil {
				rt = opts.ScheduledTimeMs
			}
			allStops = append(allStops, models.RouteStopInfo{
				ID:              opts.StopID,
				Code:            sm.Code,
				Name:            sm.Name,
				Lat:             sm.Lat,
				Lon:             sm.Lon,
				ArrivalTimeMs:   rt,
				ScheduledTimeMs: opts.ScheduledTimeMs,
				RealTimeMs:      rt,
				DelaySec:        opts.DelaySec,
			})
		}
	}

	var trainNum string
	if resolvedType == models.VehicleTrain {
		trainNum = extractRailTrainNumber(lineLabel, tripID)
	}
	var vtStatus *ViaggiatrenoDetailedStatus
	if s.allowViaggiatreno && resolvedType == models.VehicleTrain && trainNum != "" &&
		(feedID == "italia-trenitalia" || feedID == "italia-italo" || strings.HasPrefix(feedID, "italia") || feedID == "fr-sncf" || feedID == "fr-trenitalia") {
		originHint := ""
		if len(allStops) > 0 {
			originHint = allStops[0].Name
		}
		vtStatus = s.viaggiatreno.GetTrainStatusByNumber(ctx, trainNum, originHint)
	}

	if vtStatus != nil && len(vtStatus.Stops) > 0 {
		if len(allStops) == 0 {
			refLat, refLon := fallbackCenterForFeed(cfg)
			for i, vs := range vtStatus.Stops {
				plat := firstNonEmptyStr(vs.ConfirmedPlatform, vs.ScheduledPlatform, vs.Platform)
				rt := vs.RealTimeMs
				if rt == nil {
					rt = vs.ScheduledTimeMs
				}
				d := vs.DelaySec
				if d == nil {
					d = vtStatus.DelaySec
				}
				seq := i + 1
				isConf := vs.IsPlatformConfirmed || vs.ConfirmedPlatform != ""
				allStops = append(allStops, models.RouteStopInfo{
					ID:                  fmt.Sprintf("vt:%s:%d", trainNum, i),
					Name:                vs.Name,
					Lat:                 refLat,
					Lon:                 refLon,
					Sequence:            &seq,
					ScheduledTimeMs:     vs.ScheduledTimeMs,
					RealTimeMs:          rt,
					ArrivalTimeMs:       rt,
					DelaySec:            d,
					PlatformLabel:       plat,
					ScheduledPlatform:   vs.ScheduledPlatform,
					ConfirmedPlatform:   vs.ConfirmedPlatform,
					IsPlatformConfirmed: boolPtr(isConf),
				})
			}
		} else {
			mergeVTStopsIntoRouteStops(allStops, vtStatus.Stops)
		}
	}

	nextIdx := -1
	if len(allStops) > 0 {
		for i, st := range allStops {
			t := firstNonNilInt64(st.RealTimeMs, st.ScheduledTimeMs, st.ArrivalTimeMs)
			if t != nil && *t >= now-45_000 {
				nextIdx = i
				break
			}
		}
	}

	isCancelled := (tuEntry != nil && tuEntry.isCancelled) || opts.IsCancelled || (vtStatus != nil && vtStatus.Cancelled)
	isCompleted := vtStatus != nil && vtStatus.Arrived
	if !isCompleted && len(allStops) > 0 && nextIdx == -1 {
		last := allStops[len(allStops)-1]
		lastT := firstNonNilInt64(last.RealTimeMs, last.ScheduledTimeMs)
		if (lastT != nil && *lastT < now-45_000) || opts.IsPassed {
			isCompleted = true
		}
	}

	for i := range allStops {
		passed := nextIdx == -1 || i < nextIdx
		isNext := i == nextIdx
		allStops[i].IsPassed = boolPtr(passed)
		allStops[i].IsNext = boolPtr(isNext)
	}

	var shape []models.CoordPair
	if tripMeta != nil && tripMeta.ShapeID != "" && idx != nil {
		if flat, okSh := idx.Shapes[tripMeta.ShapeID]; okSh {
			shape = unpackFloat32Shape(flat)
		}
	}
	routeKey := tripID
	if tripMeta != nil && tripMeta.RouteID != "" {
		routeKey = tripMeta.RouteID
	}
	shape = s.resolveDetailedNetworkShape(ctx, shape, resolvedType, feedID, routeKey, allStops, nextIdx, nil)

	var nextStop *models.RouteStopInfo
	if nextIdx >= 0 && nextIdx < len(allStops) {
		ns := allStops[nextIdx]
		nextStop = &ns
	}
	var delaySec *int
	switch {
	case vtStatus != nil && vtStatus.DelaySec != nil:
		delaySec = vtStatus.DelaySec
	case nextStop != nil && nextStop.DelaySec != nil:
		delaySec = nextStop.DelaySec
	case tuEntry != nil && tuEntry.delaySec != nil:
		delaySec = tuEntry.delaySec
	case opts.DelaySec != nil:
		delaySec = opts.DelaySec
	case len(allStops) > 0:
		delaySec = allStops[len(allStops)-1].DelaySec
	}
	backfillStopTimes(allStops, delaySec)
	if nextIdx >= 0 && nextIdx < len(allStops) {
		ns := allStops[nextIdx]
		nextStop = &ns
	}

	var previousStops, upcomingStops []models.RouteStopInfo
	if nextIdx == -1 {
		previousStops = append([]models.RouteStopInfo(nil), allStops...)
		upcomingStops = []models.RouteStopInfo{}
	} else {
		if nextIdx > 0 {
			previousStops = append([]models.RouteStopInfo(nil), allStops[:nextIdx]...)
		} else {
			previousStops = []models.RouteStopInfo{}
		}
		upcomingStops = append([]models.RouteStopInfo(nil), allStops[nextIdx:]...)
	}

	var lastStop, anchorStop *models.RouteStopInfo
	if len(allStops) > 0 {
		lastStop = &allStops[len(allStops)-1]
	}
	if nextIdx > 0 && nextIdx-1 < len(allStops) {
		anchorStop = &allStops[nextIdx-1]
	} else if lastStop != nil {
		anchorStop = lastStop
	} else if len(allStops) > 0 {
		anchorStop = &allStops[0]
	}

	destination := ""
	if tripMeta != nil {
		destination = strings.TrimSpace(tripMeta.Headsign)
	}
	if destination == "" && vtStatus != nil {
		destination = vtStatus.Destination
	}
	if destination == "" {
		destination = opts.Destination
	}
	if destination == "" && lastStop != nil {
		destination = lastStop.Name
	}
	if destination == "" && routeMeta != nil {
		destination = routeMeta.LongName
	}
	if destination == "" {
		destination = lineLabel
	}

	callsign := lineLabel
	if trainNum != "" && !strings.Contains(lineLabel, trainNum) {
		callsign = lineLabel + " " + trainNum
	}

	fallbackLat, fallbackLon := fallbackCenterForFeed(cfg)
	if anchorStop != nil {
		fallbackLat = anchorStop.Lat
		fallbackLon = anchorStop.Lon
	}

	tripStatus := "scheduled"
	if isCompleted {
		tripStatus = "completed"
	} else if opts.IsPassed && len(previousStops) > 0 {
		tripStatus = "passed_stop"
	}

	originName := ""
	if len(allStops) > 0 {
		originName = allStops[0].Name
	} else if vtStatus != nil {
		originName = vtStatus.Origin
	}
	lastDetectedStop := ""
	if vtStatus != nil && vtStatus.LastDetectedStopName != "" {
		lastDetectedStop = vtStatus.LastDetectedStopName
	} else if isCompleted && lastStop != nil {
		lastDetectedStop = lastStop.Name
	} else if len(previousStops) > 0 {
		lastDetectedStop = previousStops[len(previousStops)-1].Name
	}

	var rawRouteID string
	if tripMeta != nil {
		rawRouteID = tripMeta.RouteID
	}
	var lastDetectedTimeMs *int64
	var officialNotice, anomalyType string
	if vtStatus != nil {
		lastDetectedTimeMs = vtStatus.LastDetectedTimeMs
		officialNotice = vtStatus.OfficialNotice
		anomalyType = vtStatus.AnomalyType
	}

	vehicle := models.VehicleRecord{
		ID:        syntheticID,
		Type:      resolvedType,
		Callsign:  callsign,
		Lat:       fallbackLat,
		Lon:       fallbackLon,
		Altitude:  0,
		Speed:     0,
		Heading:   0,
		UpdatedAt: now,
		Meta: &models.VehicleMeta{
			Source:             feedID,
			Operator:           cfg.Operator,
			City:               cfg.City,
			RouteID:            lineLabel,
			RawRouteID:         rawRouteID,
			TripID:             tripID,
			Origin:             originName,
			Destination:        destination,
			IsScheduled:        boolPtr(true),
			TripStatus:         tripStatus,
			LastDetectedStop:   lastDetectedStop,
			LastDetectedTimeMs: lastDetectedTimeMs,
			OfficialNotice:     officialNotice,
			AnomalyType:        anomalyType,
		},
	}

	if shape == nil {
		shape = []models.CoordPair{}
	}
	route := models.VehicleRouteDetails{
		VehicleID:      syntheticID,
		RouteShortName: lineLabel,
		RouteLongName:  longName,
		Destination:    destination,
		NextStop:       nextStop,
		PreviousStops:  previousStops,
		UpcomingStops:  upcomingStops,
		AllStops:       allStops,
		Shape:          shape,
		Trail:          []models.CoordPair{},
		DelaySec:       delaySec,
		IsCancelled:    boolPtrIfTrue(isCancelled),
		Source:         "gtfs",
	}

	s.resolvedCache.Set(syntheticID, cachedResolvedRoute{
		data:      route,
		expiresAt: now + resolvedCacheTTL.Milliseconds(),
	})
	s.tripVehicleSnapshotCache.Set(syntheticID, cachedVehicleSnap{
		vehicle:   vehicle,
		expiresAt: now + resolvedCacheTTL.Milliseconds(),
	})

	return &TripStatusResult{Vehicle: vehicle, Route: route}, nil
}

// GetStopsInBounds returns stop pins inside bbox.
func (s *Service) GetStopsInBounds(
	ctx context.Context,
	bbox models.BoundingBox,
	maxStops int,
	onlyTrainStations bool,
) ([]models.MapStopPin, error) {
	res, err := s.GetStopsInBoundsDetailed(ctx, bbox, maxStops, onlyTrainStations)
	if err != nil {
		return []models.MapStopPin{}, err
	}
	return res.Stops, nil
}

// GetStopsInBoundsDetailed returns stop pins inside bbox using world-coordinate grid bucketing,
// rail/metro priority reservation, 1500ms cold-feed partial detection, and truncation status.
func (s *Service) GetStopsInBoundsDetailed(
	ctx context.Context,
	bbox models.BoundingBox,
	maxStops int,
	onlyTrainStations bool,
) (StopsBoundsResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if maxStops <= 0 {
		maxStops = 1200
	}

	latSpan := math.Abs(bbox.MaxLat - bbox.MinLat)
	lonSpan := math.Abs(bbox.MaxLon - bbox.MinLon)
	regionalRailMode := onlyTrainStations || latSpan > 0.35 || lonSpan > 0.45

	if latSpan > 1.35 || lonSpan > 1.85 {
		return StopsBoundsResult{Stops: []models.MapStopPin{}, Partial: false, Truncated: false}, nil
	}

	cacheKey := fmt.Sprintf("%.3f,%.3f,%.3f,%.3f|%d|%d", bbox.MinLat, bbox.MaxLat, bbox.MinLon, bbox.MaxLon, maxStops, boolToIntVal(regionalRailMode))
	now := time.Now().UnixMilli()
	if cached, ok := s.stopsBBoxCache.Get(cacheKey); ok && cached.expiresAt > now {
		out := make([]models.MapStopPin, len(cached.data))
		copy(out, cached.data)
		return StopsBoundsResult{Stops: out, Partial: false, Truncated: cached.truncated}, nil
	}

	feedIDs := s.discoverFeedsForBBox(bbox)
	if regionalRailMode {
		filtered := feedIDs[:0]
		for _, fid := range feedIDs {
			if cfg := s.getFeed(fid); cfg != nil && cfg.DefaultType == models.VehicleTrain {
				filtered = append(filtered, fid)
			}
		}
		feedIDs = filtered
	}
	if len(feedIDs) == 0 {
		return StopsBoundsResult{Stops: []models.MapStopPin{}, Partial: false, Truncated: false}, nil
	}

	if !regionalRailMode {
		s.PrewarmViewport((bbox.MinLat+bbox.MaxLat)/2, (bbox.MinLon+bbox.MaxLon)/2)
	}

	var rawMu sync.Mutex
	var rawStops []models.MapStopPin
	hasPendingFeed := false

	var wg sync.WaitGroup
	for _, fid := range feedIDs {
		wg.Add(1)
		go func(feedID string) {
			defer wg.Done()
			cfg := s.getFeed(feedID)
			if cfg == nil {
				return
			}

			if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL) {
				if rows, err := s.sqliteStore.QueryStopsInBBox(feedID, bbox.MinLat, bbox.MaxLat, bbox.MinLon, bbox.MaxLon); err == nil {
					s.mu.RLock()
					overrides := s.stopTypeOverrides[feedID]
					s.mu.RUnlock()

					local := make([]models.MapStopPin, 0, len(rows))
					for _, row := range rows {
						if rePlatformSubStop.MatchString(row.StopID) {
							continue
						}
						baseID := canonicalStationBaseID(row.StopID)
						if ((row.Meta.LocationType != nil && *row.Meta.LocationType == 1) || reStationWrapperStop.MatchString(row.StopID)) && baseID != row.StopID {
							if baseRow, _ := s.sqliteStore.GetStop(feedID, baseID); baseRow != nil {
								continue
							}
						}
						vType := resolveSQLiteStopType(row, baseID, cfg, overrides)
						local = append(local, models.MapStopPin{
							StopID:      row.StopID,
							StopCode:    row.Meta.Code,
							StopName:    row.Meta.Name,
							Desc:        row.Meta.Desc,
							FeedID:      feedID,
							VehicleType: vType,
							Lat:         row.Meta.Lat,
							Lon:         row.Meta.Lon,
						})
					}
					rawMu.Lock()
					rawStops = append(rawStops, local...)
					rawMu.Unlock()
					return
				}
			}

			var idx *gtfspkg.CompactGtfsIndex
			var timedOut bool
			if s.staticCache.Has(feedID) {
				idx, _ = s.loadStaticIndex(ctx, cfg)
			} else if len(s.zipBuildSem) > 0 {
				// Another heavy ZIP download is already running; warm in background without stalling HTTP
				s.backgroundWarmStaticIndex(cfg)
				timedOut = true
			} else {
				idx, timedOut = s.loadStaticIndexWithTimeout(ctx, cfg, 350*time.Millisecond)
			}
			if idx == nil {
				if timedOut {
					rawMu.Lock()
					hasPendingFeed = true
					rawMu.Unlock()
				}
				return
			}

			entries := gtfspkg.QueryStopsInBBoxFromIndex(idx, bbox.MinLat, bbox.MaxLat, bbox.MinLon, bbox.MaxLon)
			local := make([]models.MapStopPin, 0, len(entries))
			for _, ent := range entries {
				if rePlatformSubStop.MatchString(ent.StopID) {
					continue
				}
				baseID := canonicalStationBaseID(ent.StopID)
				if ((ent.Meta.LocationType != nil && *ent.Meta.LocationType == 1) || reStationWrapperStop.MatchString(ent.StopID)) && baseID != ent.StopID {
					if _, exists := idx.Stops[baseID]; exists {
						continue
					}
				}
				vType := s.resolveStopVehicleType(feedID, ent.StopID, ent.Meta.Name, cfg, idx)
				local = append(local, models.MapStopPin{
					StopID:      ent.StopID,
					StopCode:    ent.Meta.Code,
					StopName:    ent.Meta.Name,
					Desc:        ent.Meta.Desc,
					FeedID:      feedID,
					VehicleType: vType,
					Lat:         ent.Meta.Lat,
					Lon:         ent.Meta.Lon,
				})
			}
			rawMu.Lock()
			rawStops = append(rawStops, local...)
			rawMu.Unlock()
		}(fid)
	}
	wg.Wait()

	if len(rawStops) == 0 {
		return StopsBoundsResult{
			Stops:     []models.MapStopPin{},
			Partial:   hasPendingFeed,
			Truncated: false,
		}, nil
	}

	// Deterministic input order before deduplication across parallel goroutines
	sort.Slice(rawStops, func(i, j int) bool {
		if rawStops[i].FeedID != rawStops[j].FeedID {
			return rawStops[i].FeedID < rawStops[j].FeedID
		}
		return rawStops[i].StopID < rawStops[j].StopID
	})

	pinPriority := func(st models.MapStopPin) int {
		p := 0
		if st.FeedID == "italia-trenitalia" || st.FeedID == "eu-eurostar" || st.FeedID == "fr-sncf" || st.FeedID == "de-db-fv" || strings.HasSuffix(strings.ToLower(st.FeedID), "-metro") {
			p += 4
		}
		if !reStationSuffix.MatchString(st.StopID) {
			p += 2
		}
		if st.StopCode != "" {
			p++
		}
		return p
	}

	dedupedStops := make([]models.MapStopPin, 0, len(rawStops))
	for _, cand := range rawStops {
		if cand.VehicleType == models.VehicleTrain || cand.VehicleType == models.VehicleMetro {
			candNorm := normalizeStopName(cand.StopName)
			candMetroNorm := candNorm
			if cand.VehicleType == models.VehicleMetro {
				candMetroNorm = normalizeMetroBaseName(cand.StopName)
			}
			candBase := canonicalStationBaseID(cand.StopID)
			merged := false
			for i := range dedupedStops {
				prev := dedupedStops[i]
				if prev.VehicleType != cand.VehicleType {
					continue
				}
				dist := geo.HaversineMeters(cand.Lat, cand.Lon, prev.Lat, prev.Lon)
				sameName := candNorm != "" && candNorm == normalizeStopName(prev.StopName)
				sameMetroName := cand.VehicleType == models.VehicleMetro && candMetroNorm != "" && candMetroNorm == normalizeMetroBaseName(prev.StopName)
				isDup := false
				if cand.VehicleType == models.VehicleTrain {
					isDup = (prev.FeedID == cand.FeedID && canonicalStationBaseID(prev.StopID) == candBase && dist <= 350) ||
						(sameName && dist <= 280) ||
						(prev.FeedID != cand.FeedID && dist <= 130)
				} else {
					isDup = (prev.FeedID == cand.FeedID && canonicalStationBaseID(prev.StopID) == candBase && dist <= 220) ||
						((sameName || sameMetroName) && dist <= 135)
				}
				if isDup {
					if pinPriority(cand) > pinPriority(prev) {
						dedupedStops[i] = cand
					}
					merged = true
					break
				}
			}
			if merged {
				continue
			}
		}
		dedupedStops = append(dedupedStops, cand)
	}

	centerLat := (bbox.MinLat + bbox.MaxLat) / 2.0
	centerLon := (bbox.MinLon + bbox.MaxLon) / 2.0
	lessByCenter := func(a, b models.MapStopPin) bool {
		da := (a.Lat-centerLat)*(a.Lat-centerLat) + (a.Lon-centerLon)*(a.Lon-centerLon)
		db := (b.Lat-centerLat)*(b.Lat-centerLat) + (b.Lon-centerLon)*(b.Lon-centerLon)
		if da != db {
			return da < db
		}
		return a.StopID < b.StopID
	}

	var railAndMetro, surfaceStops []models.MapStopPin
	for _, st := range dedupedStops {
		if st.VehicleType == models.VehicleTrain || st.VehicleType == models.VehicleMetro {
			railAndMetro = append(railAndMetro, st)
		} else {
			surfaceStops = append(surfaceStops, st)
		}
	}
	sort.Slice(railAndMetro, func(i, j int) bool { return lessByCenter(railAndMetro[i], railAndMetro[j]) })

	prioCap := (maxStops * 35) / 100
	if prioCap < 35 {
		prioCap = 35
	}
	if prioCap > 110 {
		prioCap = 110
	}
	if prioCap > maxStops {
		prioCap = maxStops
	}
	if prioCap > len(railAndMetro) {
		prioCap = len(railAndMetro)
	}
	priorityRail := railAndMetro[:prioCap]
	remainingSlots := maxStops - len(priorityRail)
	if remainingSlots < 0 {
		remainingSlots = 0
	}

	var selectedSurface []models.MapStopPin
	if len(surfaceStops) <= remainingSlots {
		sort.Slice(surfaceStops, func(i, j int) bool { return lessByCenter(surfaceStops[i], surfaceStops[j]) })
		selectedSurface = surfaceStops
	} else if remainingSlots > 0 {
		targetCells := remainingSlots / 2
		if targetCells < 24 {
			targetCells = 24
		}
		if targetCells > 120 {
			targetCells = 120
		}
		area := math.Max(1e-7, math.Abs(bbox.MaxLat-bbox.MinLat)*math.Abs(bbox.MaxLon-bbox.MinLon))
		rawStep := math.Sqrt(area / float64(targetCells))
		gridSteps := [6]float64{0.002, 0.004, 0.008, 0.016, 0.032, 0.064}
		cellDeg := 0.064
		for _, step := range gridSteps {
			if step >= rawStep {
				cellDeg = step
				break
			}
		}

		type gridBucket struct {
			key   string
			gx    int
			gy    int
			items []models.MapStopPin
		}
		bucketMap := make(map[string]*gridBucket, len(surfaceStops)/2+1)
		for _, st := range surfaceStops {
			gx := int(math.Floor(st.Lat / cellDeg))
			gy := int(math.Floor(st.Lon / cellDeg))
			key := fmt.Sprintf("%d,%d", gx, gy)
			b, ok := bucketMap[key]
			if !ok {
				b = &gridBucket{key: key, gx: gx, gy: gy}
				bucketMap[key] = b
			}
			b.items = append(b.items, st)
		}

		sortedBuckets := make([]*gridBucket, 0, len(bucketMap))
		for _, b := range bucketMap {
			sort.Slice(b.items, func(i, j int) bool {
				ta := 1
				if b.items[i].VehicleType == models.VehicleTram {
					ta = 0
				}
				tb := 1
				if b.items[j].VehicleType == models.VehicleTram {
					tb = 0
				}
				if ta != tb {
					return ta < tb
				}
				ca := 1
				if b.items[i].StopCode != "" {
					ca = 0
				}
				cb := 1
				if b.items[j].StopCode != "" {
					cb = 0
				}
				if ca != cb {
					return ca < cb
				}
				return b.items[i].StopID < b.items[j].StopID
			})
			sortedBuckets = append(sortedBuckets, b)
		}

		sort.Slice(sortedBuckets, func(i, j int) bool {
			ba, bb := sortedBuckets[i], sortedBuckets[j]
			bLatA := (float64(ba.gx) + 0.5) * cellDeg
			bLonA := (float64(ba.gy) + 0.5) * cellDeg
			bLatB := (float64(bb.gx) + 0.5) * cellDeg
			bLonB := (float64(bb.gy) + 0.5) * cellDeg
			dA := (bLatA-centerLat)*(bLatA-centerLat) + (bLonA-centerLon)*(bLonA-centerLon)
			dB := (bLatB-centerLat)*(bLatB-centerLat) + (bLonB-centerLon)*(bLonB-centerLon)
			if dA != dB {
				return dA < dB
			}
			return ba.key < bb.key
		})

		selectedSurface = make([]models.MapStopPin, 0, remainingSlots)
		for round := 0; len(selectedSurface) < remainingSlots; round++ {
			pickedAny := false
			for _, b := range sortedBuckets {
				if round < len(b.items) {
					selectedSurface = append(selectedSurface, b.items[round])
					pickedAny = true
					if len(selectedSurface) >= remainingSlots {
						break
					}
				}
			}
			if !pickedAny {
				break
			}
		}
	}

	selected := make([]models.MapStopPin, 0, len(priorityRail)+len(selectedSurface))
	selected = append(selected, priorityRail...)
	selected = append(selected, selectedSurface...)

	for i := range selected {
		twins := 0
		for j := range selected {
			if i == j {
				continue
			}
			if geo.HaversineMeters(selected[i].Lat, selected[i].Lon, selected[j].Lat, selected[j].Lon) <= 65 {
				twins++
			}
		}
		if twins > 0 {
			tc := twins + 1
			selected[i].TwinCount = &tc
		}
	}

	truncated := len(selected) < len(dedupedStops)
	if !hasPendingFeed {
		cachedCopy := make([]models.MapStopPin, len(selected))
		copy(cachedCopy, selected)
		s.stopsBBoxCache.Set(cacheKey, cachedStopsBBox{
			data:      cachedCopy,
			truncated: truncated,
			expiresAt: time.Now().UnixMilli() + stopsBBoxCacheTTL.Milliseconds(),
		})
	}

	return StopsBoundsResult{
		Stops:     selected,
		Partial:   hasPendingFeed,
		Truncated: truncated,
	}, nil
}

// FindNearbyStop finds the highest-scoring GTFS stop within radiusMeters, respecting optional name & preferType hints.
func (s *Service) FindNearbyStop(
	ctx context.Context,
	lat, lon, radiusMeters float64,
	nameHint, preferType string,
) (*models.MapStopPin, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if radiusMeters <= 0 {
		radiusMeters = 55
	}
	delta := math.Max(0.0025, (radiusMeters*1.35)/111_000.0)
	stops, err := s.GetStopsInBounds(ctx, models.BoundingBox{
		MinLat: lat - delta,
		MaxLat: lat + delta,
		MinLon: lon - delta,
		MaxLon: lon + delta,
	}, 360, false)
	if err != nil {
		return nil, err
	}

	rawHint := ""
	if strings.TrimSpace(nameHint) != "" {
		rawHint = normalizeStopName(nameHint)
	}
	var hintTokens []string
	for _, tok := range strings.Fields(rawHint) {
		if len(tok) < 2 {
			continue
		}
		switch tok {
		case "stazione", "station", "fermata", "fs", "di", "metro":
			continue
		}
		hintTokens = append(hintTokens, tok)
	}

	var best *models.MapStopPin
	bestScore := math.Inf(1)

	for i := range stops {
		st := stops[i]
		d := geo.HaversineMeters(lat, lon, st.Lat, st.Lon)
		if d > radiusMeters {
			continue
		}
		score := d
		if preferType != "" {
			if string(st.VehicleType) == preferType {
				score -= 420
			} else if preferType == string(models.VehicleTrain) {
				score += 260
			}
		}
		if len(hintTokens) > 0 {
			stopNorm := normalizeStopName(st.StopName)
			if stopNorm == rawHint {
				score -= 520
			} else {
				hits := 0
				for _, tok := range hintTokens {
					if strings.Contains(stopNorm, tok) {
						hits++
					}
				}
				if hits > 0 {
					score -= math.Round(380.0 * float64(hits) / float64(len(hintTokens)))
				}
			}
		}
		if score < bestScore {
			bestScore = score
			cp := st
			best = &cp
		}
	}
	return best, nil
}

// SearchStops searches stops using FTS5/prefix SQLite search first with 450ms race timeout on cold ZIPs,
// multi-token scoring, Italian query expansion, typo-tolerant bigram fallback, and twin deduplication.
func (s *Service) SearchStops(
	ctx context.Context,
	query string,
	refLat, refLon *float64,
	limit int,
) ([]models.MapStopPin, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 10
	}
	rawNorm := normalizeStopName(query)
	normQ := expandItalianStopQuery(rawNorm)
	if normQ == "" {
		normQ = rawNorm
	}
	rawLower := strings.ToLower(strings.TrimSpace(query))
	if len(normQ) < 2 {
		return []models.MapStopPin{}, nil
	}

	tokens := strings.Fields(normQ)
	if len(tokens) == 0 {
		return []models.MapStopPin{}, nil
	}

	stationTokens := map[string]struct{}{
		"stazione": {}, "staz": {}, "fs": {}, "ferroviaria": {},
		"ferrovia": {}, "treno": {}, "treni": {}, "rfi": {},
	}
	queryHasStationToken := false
	var nonStationTokens []string
	for _, tok := range tokens {
		if _, isSt := stationTokens[tok]; isSt {
			queryHasStationToken = true
		} else {
			nonStationTokens = append(nonStationTokens, tok)
		}
	}
	queryWithoutStation := strings.TrimSpace(strings.Join(nonStationTokens, " "))

	feedsToEnsureSet := make(map[string]struct{})
	s.mu.RLock()
	for fid, cfg := range s.feedsByID {
		cityNorm := normalizeStopName(cfg.City)
		opNorm := normalizeStopName(cfg.Operator)
		feedNorm := normalizeStopName(fid)
		hasLen3 := false
		for _, tok := range tokens {
			if len(tok) >= 3 {
				hasLen3 = true
				if strings.Contains(cityNorm, tok) || strings.Contains(opNorm, tok) || strings.Contains(feedNorm, tok) {
					feedsToEnsureSet[fid] = struct{}{}
				}
			}
		}
		if cfg.DefaultType == models.VehicleTrain && (hasLen3 || queryHasStationToken) {
			feedsToEnsureSet[fid] = struct{}{}
		}
	}
	s.mu.RUnlock()

	if refLat != nil && refLon != nil {
		nearIDs := s.discoverFeedsForBBox(models.BoundingBox{
			MinLat: *refLat - 0.15,
			MaxLat: *refLat + 0.15,
			MinLon: *refLon - 0.20,
			MaxLon: *refLon + 0.20,
		})
		for i, fid := range nearIDs {
			if i >= 5 {
				break
			}
			feedsToEnsureSet[fid] = struct{}{}
		}
	}

	feedsToEnsure := make([]string, 0, len(feedsToEnsureSet))
	for fid := range feedsToEnsureSet {
		feedsToEnsure = append(feedsToEnsure, fid)
	}
	sort.Strings(feedsToEnsure)

	if len(feedsToEnsure) > 0 {
		capLoad := len(feedsToEnsure)
		if capLoad > 4 {
			capLoad = 4
		}
		for _, fid := range feedsToEnsure[:capLoad] {
			cfg := s.getFeed(fid)
			if cfg == nil {
				continue
			}
			if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(fid, cfg.StaticGTFSURL) {
				continue
			}
			if s.staticCache.Has(fid) {
				continue
			}
			// Zero-wait on cold ZIPs during live typing; warm asynchronously in background
			s.backgroundWarmStaticIndex(cfg)
		}
	}

	type scoredPin struct {
		pin   models.MapStopPin
		score float64
	}
	var matches []scoredPin
	seenStopKeys := make(map[string]struct{})

	scoreStopCandidate := func(
		feedID, stopID string,
		meta gtfspkg.GtfsStopMeta,
		resolvedVehicleType models.VehicleType,
		feedContext string,
		hasExplicitCityMatch bool,
	) {
		seenKey := feedID + ":" + stopID
		if _, dup := seenStopKeys[seenKey]; dup {
			return
		}
		seenStopKeys[seenKey] = struct{}{}

		nameNorm := normalizeStopName(meta.Name)
		codeLower := strings.ToLower(meta.Code)
		idLower := strings.ToLower(stopID)
		descNorm := ""
		if meta.Desc != "" {
			descNorm = normalizeStopName(meta.Desc)
		}

		if (codeLower != "" && codeLower == rawLower) || idLower == rawLower {
			matches = append(matches, scoredPin{
				pin: models.MapStopPin{
					StopID:      stopID,
					StopCode:    meta.Code,
					StopName:    meta.Name,
					Desc:        meta.Desc,
					FeedID:      feedID,
					VehicleType: resolvedVehicleType,
					Lat:         meta.Lat,
					Lon:         meta.Lon,
				},
				score: 140,
			})
			return
		}

		stopWords := strings.Fields(nameNorm)
		combinedHaystack := nameNorm + " " + codeLower + " " + descNorm + " " + feedContext
		metaIsStation := (meta.LocationType != nil && *meta.LocationType == 1) ||
			reStationWrapperStop.MatchString(stopID) ||
			resolvedVehicleType == models.VehicleTrain

		allTokensMatch := true
		score := 0.0
		matchedInStopText := 0

		for _, tok := range tokens {
			if _, isSt := stationTokens[tok]; isSt && metaIsStation {
				score += 55
				matchedInStopText++
				continue
			}
			wordExact := false
			wordPrefix := false
			for _, w := range stopWords {
				if w == tok {
					wordExact = true
					break
				}
				if strings.HasPrefix(w, tok) {
					wordPrefix = true
				}
			}
			inName := strings.Contains(nameNorm, tok)
			inCodeOrDesc := (codeLower != "" && strings.Contains(codeLower, tok)) || (descNorm != "" && strings.Contains(descNorm, tok))

			switch {
			case wordExact:
				score += 42
				matchedInStopText++
			case wordPrefix:
				score += 30
				matchedInStopText++
			case inName:
				score += 18
				matchedInStopText++
			case inCodeOrDesc:
				score += 14
				matchedInStopText++
			case strings.Contains(feedContext, tok):
				score += 16
			case !strings.Contains(combinedHaystack, tok):
				allTokensMatch = false
			}
			if !allTokensMatch {
				break
			}
		}

		if !allTokensMatch || matchedInStopText == 0 {
			return
		}

		switch {
		case nameNorm == normQ:
			score += 45
		case queryWithoutStation != "" && nameNorm == queryWithoutStation:
			score += 55
		case strings.HasPrefix(nameNorm, normQ) || (queryWithoutStation != "" && strings.HasPrefix(nameNorm, queryWithoutStation)):
			score += 25
		case strings.Contains(nameNorm, normQ) || (queryWithoutStation != "" && strings.Contains(nameNorm, queryWithoutStation)):
			score += 14
		}

		switch resolvedVehicleType {
		case models.VehicleTrain:
			if nameNorm == normQ {
				score += 34
			} else {
				score += 22
			}
			if queryHasStationToken {
				score += 65
			}
			if reEuroForeignFeed.MatchString(feedID) {
				hasForeignTok := false
				for _, t := range tokens {
					if reForeignRailQuery.MatchString(t) {
						hasForeignTok = true
						break
					}
				}
				if !hasForeignTok {
					score -= 22
				}
			}
			if feedID == "italia-trenitalia" {
				score += 16
			}
		case models.VehicleMetro:
			if strings.Contains(nameNorm, normQ) {
				score += 26
			} else {
				score += 18
			}
			if queryHasStationToken && metaIsStation {
				score += 25
			}
		default:
			if queryHasStationToken && !metaIsStation {
				score -= 35
			}
		}

		if metaIsStation || (meta.Desc != "" && reMetroDescHint.MatchString(meta.Name+" "+meta.Desc)) {
			score += 10
		}

		if refLat != nil && refLon != nil && !hasExplicitCityMatch {
			distKm := geo.HaversineMeters(*refLat, *refLon, meta.Lat, meta.Lon) / 1000.0
			if distKm < 12 {
				score += 24
			} else if distKm < 35 {
				score += 10
			}
			score -= math.Min(48, distKm*0.45)
		}

		matches = append(matches, scoredPin{
			pin: models.MapStopPin{
				StopID:      stopID,
				StopCode:    meta.Code,
				StopName:    meta.Name,
				Desc:        meta.Desc,
				FeedID:      feedID,
				VehicleType: resolvedVehicleType,
				Lat:         meta.Lat,
				Lon:         meta.Lon,
			},
			score: score,
		})
	}

	sqliteScanned := make(map[string]struct{})
	if s.sqliteStore != nil && s.sqliteStore.Enabled() {
		candTokens := nonStationTokens
		if len(candTokens) == 0 {
			candTokens = tokens
		}
		longestToken := pickLongestToken(candTokens)

		sqlFeedSet := make(map[string]struct{}, len(feedsToEnsure)+len(gtfspkg.PriorityPrewarmFeedIDs))
		for _, fid := range feedsToEnsure {
			sqlFeedSet[fid] = struct{}{}
		}
		for _, fid := range gtfspkg.PriorityPrewarmFeedIDs {
			sqlFeedSet[fid] = struct{}{}
		}
		// Also include any registered feeds that already have a SQLite DB on disk if not scanned yet
		s.mu.RLock()
		for fid := range s.feedsByID {
			if len(sqlFeedSet) >= 24 {
				break
			}
			sqlFeedSet[fid] = struct{}{}
		}
		s.mu.RUnlock()

		for feedID := range sqlFeedSet {
			cfg := s.getFeed(feedID)
			if cfg == nil || !s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL) {
				continue
			}
			sqliteScanned[feedID] = struct{}{}
			feedContext := normalizeStopName(cfg.City) + " " + normalizeStopName(cfg.Operator) + " " + normalizeStopName(feedID)
			hasExplicitCityMatch := false
			var nonContextTokens []string
			for _, tok := range tokens {
				if strings.Contains(feedContext, tok) {
					hasExplicitCityMatch = true
				}
			}
			for _, tok := range candTokens {
				if !strings.Contains(feedContext, tok) {
					nonContextTokens = append(nonContextTokens, tok)
				}
			}
			stopFilterToken := pickLongestToken(nonContextTokens)
			if stopFilterToken == "" {
				stopFilterToken = longestToken
			}
			sqlRows, err := s.sqliteStore.SearchStops(feedID, stopFilterToken, rawLower, 75)
			if err != nil || len(sqlRows) == 0 {
				continue
			}
			s.mu.RLock()
			overrides := s.stopTypeOverrides[feedID]
			s.mu.RUnlock()

			for _, row := range sqlRows {
				if rePlatformSubStop.MatchString(row.StopID) {
					continue
				}
				baseID := canonicalStationBaseID(row.StopID)
				vType := s.resolveStopVehicleType(feedID, row.StopID, row.Meta.Name, cfg, nil)
				if overrides != nil {
					if ov, ok := overrides[row.StopID]; ok {
						vType = ov
					} else if ov, ok := overrides[baseID]; ok {
						vType = ov
					} else if row.IsMetro {
						vType = models.VehicleMetro
					}
				} else if row.IsMetro {
					vType = models.VehicleMetro
				}
				scoreStopCandidate(feedID, row.StopID, row.Meta, vType, feedContext, hasExplicitCityMatch)
			}
		}
	}

	for _, ent := range s.staticCache.Entries() {
		feedID, idx := ent.key, ent.val
		if idx == nil {
			continue
		}
		if _, done := sqliteScanned[feedID]; done {
			continue
		}
		cfg := s.getFeed(feedID)
		if cfg == nil {
			continue
		}
		feedContext := normalizeStopName(cfg.City) + " " + normalizeStopName(cfg.Operator) + " " + normalizeStopName(feedID)
		hasExplicitCityMatch := false
		for _, tok := range tokens {
			if strings.Contains(feedContext, tok) {
				hasExplicitCityMatch = true
				break
			}
		}
		for stopID, meta := range idx.Stops {
			if rePlatformSubStop.MatchString(stopID) {
				continue
			}
			baseID := canonicalStationBaseID(stopID)
			if ((meta.LocationType != nil && *meta.LocationType == 1) || reStationWrapperStop.MatchString(stopID)) && baseID != stopID {
				if _, exists := idx.Stops[baseID]; exists {
					continue
				}
			}
			vType := s.resolveStopVehicleType(feedID, stopID, meta.Name, cfg, idx)
			scoreStopCandidate(feedID, stopID, meta, vType, feedContext, hasExplicitCityMatch)
		}
	}

	if len(matches) < limit && len(normQ) >= 4 {
		for _, ent := range s.staticCache.Entries() {
			feedID, idx := ent.key, ent.val
			if idx == nil {
				continue
			}
			cfg := s.getFeed(feedID)
			if cfg == nil {
				continue
			}
			for stopID, meta := range idx.Stops {
				if rePlatformSubStop.MatchString(stopID) {
					continue
				}
				if _, seen := seenStopKeys[feedID+":"+stopID]; seen {
					continue
				}
				nameNorm := normalizeStopName(meta.Name)
				sim := bigramDiceSimilarity(normQ, nameNorm)
				if sim < 0.56 {
					continue
				}
				vType := s.resolveStopVehicleType(feedID, stopID, meta.Name, cfg, idx)
				fuzzyScore := sim * 75.0
				if refLat != nil && refLon != nil {
					distKm := geo.HaversineMeters(*refLat, *refLon, meta.Lat, meta.Lon) / 1000.0
					if distKm < 12 {
						fuzzyScore += 24
					} else if distKm < 35 {
						fuzzyScore += 10
					}
					fuzzyScore -= math.Min(48, distKm*0.45)
				}
				matches = append(matches, scoredPin{
					pin: models.MapStopPin{
						StopID:      stopID,
						StopCode:    meta.Code,
						StopName:    meta.Name,
						Desc:        meta.Desc,
						FeedID:      feedID,
						VehicleType: vType,
						Lat:         meta.Lat,
						Lon:         meta.Lon,
					},
					score: fuzzyScore,
				})
			}
		}
	}

	sort.SliceStable(matches, func(i, j int) bool {
		if matches[i].score != matches[j].score {
			return matches[i].score > matches[j].score
		}
		if matches[i].pin.FeedID != matches[j].pin.FeedID {
			return matches[i].pin.FeedID < matches[j].pin.FeedID
		}
		return matches[i].pin.StopID < matches[j].pin.StopID
	})

	stripPolePrefix := func(raw string) string {
		return normalizeStopName(reStopPolePrefix.ReplaceAllString(raw, ""))
	}

	deduped := make([]models.MapStopPin, 0, limit)
	for _, m := range matches {
		pin := m.pin
		strippedPin := stripPolePrefix(pin.StopName)
		mergedIdx := -1
		if strippedPin != "" {
			for i := range deduped {
				p := deduped[i]
				if stripPolePrefix(p.StopName) != strippedPin {
					continue
				}
				dist := geo.HaversineMeters(p.Lat, p.Lon, pin.Lat, pin.Lon)
				if p.VehicleType == models.VehicleTrain && pin.VehicleType == models.VehicleTrain {
					if dist < 450 {
						mergedIdx = i
						break
					}
				} else if p.FeedID == pin.FeedID && p.VehicleType == pin.VehicleType && dist < 320 {
					mergedIdx = i
					break
				}
			}
		}
		if mergedIdx >= 0 {
			nextTwins := 2
			if deduped[mergedIdx].TwinCount != nil {
				nextTwins = *deduped[mergedIdx].TwinCount + 1
			}
			deduped[mergedIdx].TwinCount = &nextTwins
			continue
		}
		deduped = append(deduped, pin)
		if len(deduped) >= limit {
			break
		}
	}

	return deduped, nil
}

// SearchRoutes searches static GTFS routes and live transit vehicles matching query.
func (s *Service) SearchRoutes(
	ctx context.Context,
	query string,
	refLat, refLon *float64,
	limit int,
) ([]models.LineSearchResult, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 8
	}
	rawNorm := normalizeStopName(query)
	if rawNorm == "" {
		return []models.LineSearchResult{}, nil
	}
	cleaned := strings.TrimSpace(regexp.MustCompile(`^(?:linea|line|bus|tram|metro|treno|train)\s+`).ReplaceAllString(rawNorm, ""))
	tokens := strings.Fields(cleaned)
	if len(tokens) == 0 {
		return []models.LineSearchResult{}, nil
	}

	feedsToLoadSet := make(map[string]struct{})
	s.mu.RLock()
	for fid, cfg := range s.feedsByID {
		cityNorm := normalizeStopName(cfg.City)
		for _, tok := range tokens {
			if len(tok) >= 3 && strings.Contains(cityNorm, tok) && !s.staticCache.Has(fid) {
				feedsToLoadSet[fid] = struct{}{}
				break
			}
		}
	}
	s.mu.RUnlock()

	if refLat != nil && refLon != nil {
		nearIDs := s.discoverFeedsForBBox(models.BoundingBox{
			MinLat: *refLat - 0.12,
			MaxLat: *refLat + 0.12,
			MinLon: *refLon - 0.15,
			MaxLon: *refLon + 0.15,
		})
		for i, fid := range nearIDs {
			if i >= 4 {
				break
			}
			if !s.staticCache.Has(fid) {
				feedsToLoadSet[fid] = struct{}{}
			}
		}
	}

	feedsToLoad := make([]string, 0, len(feedsToLoadSet))
	for fid := range feedsToLoadSet {
		feedsToLoad = append(feedsToLoad, fid)
	}
	sort.Strings(feedsToLoad)
	if len(feedsToLoad) > 0 {
		capLoad := len(feedsToLoad)
		if capLoad > 4 {
			capLoad = 4
		}
		for _, fid := range feedsToLoad[:capLoad] {
			cfg := s.getFeed(fid)
			if cfg == nil {
				continue
			}
			if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(fid, cfg.StaticGTFSURL) {
				continue
			}
			// Zero-wait on cold ZIPs during live route search; warm asynchronously in background
			s.backgroundWarmStaticIndex(cfg)
		}
	}

	type liveInfo struct {
		count int
		lat   float64
		lon   float64
	}
	liveCounts := make(map[string]liveInfo)
	if s.store != nil {
		for _, v := range s.store.QueryBBox(
			models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			[]models.VehicleType{models.VehicleTrain, models.VehicleMetro, models.VehicleTram, models.VehicleBus},
			60_000,
			"",
			false,
		) {
			if v.Type == models.VehicleAircraft || v.Type == models.VehicleShip {
				continue
			}
			src := vehicleFeedSource(v)
			lineKey := strings.ToUpper(strings.TrimSpace(vehicleLineKey(v)))
			if src == "" || lineKey == "" {
				continue
			}
			k := src + "|" + lineKey
			cur := liveCounts[k]
			if cur.count == 0 {
				cur = liveInfo{count: 1, lat: v.Lat, lon: v.Lon}
			} else {
				cur.count++
			}
			liveCounts[k] = cur
		}
	}

	type scoredRoute struct {
		item  models.LineSearchResult
		score float64
	}
	var candidates []scoredRoute
	seen := make(map[string]struct{})
	mainToken := tokens[0]
	queryNoPrefix := strings.Join(tokens, " ")

	scoreRouteEntry := func(
		feedID string,
		cfg *config.TransitFeedConfig,
		cityNorm, opNorm, routeID string,
		rMeta gtfspkg.GtfsRouteMeta,
		idx *gtfspkg.CompactGtfsIndex,
	) {
		rawLine := strings.TrimSpace(rMeta.ShortName)
		if rawLine == "" {
			rawLine = routeID
		}
		lineLabel, vType := classifyRouteMeta(cfg, rawLine, rMeta.LongName, rMeta.RouteType)
		lineNorm := normalizeStopName(lineLabel)
		longNorm := normalizeStopName(rMeta.LongName)
		haystack := lineNorm + " " + longNorm + " " + cityNorm + " " + opNorm
		for _, tok := range tokens {
			if !strings.Contains(haystack, tok) {
				return
			}
		}

		dedupKey := feedID + "|" + strings.ToUpper(lineLabel)
		if _, dup := seen[dedupKey]; dup {
			return
		}
		seen[dedupKey] = struct{}{}

		score := 0.0
		switch {
		case lineNorm == queryNoPrefix || lineNorm == mainToken:
			score += 110
		case strings.HasPrefix(lineNorm, mainToken):
			score += 65
		case strings.Contains(longNorm, queryNoPrefix):
			score += 45
		default:
			score += 25
		}

		for _, tok := range tokens {
			if len(tok) >= 3 && strings.Contains(cityNorm, tok) {
				score += 22
				break
			}
		}

		lInfo, hasLive := liveCounts[dedupKey]
		liveCount := lInfo.count
		liveBonus := float64(liveCount * 3)
		if liveBonus > 20 {
			liveBonus = 20
		}
		score += liveBonus

		var center *models.LatLonCenter
		if hasLive {
			center = &models.LatLonCenter{Lat: lInfo.lat, Lon: lInfo.lon}
		} else if idx != nil {
			if trip, ok := findFallbackTripForRoute(idx, routeID, ""); ok && trip.ShapeID != "" {
				if flat, okSh := idx.Shapes[trip.ShapeID]; okSh && len(flat) >= 2 {
					midIdx := (len(flat) / 4) * 2
					center = &models.LatLonCenter{Lat: float64(flat[midIdx]), Lon: float64(flat[midIdx+1])}
				}
			}
		}
		if center != nil && refLat != nil && refLon != nil {
			distKm := geo.HaversineMeters(*refLat, *refLon, center.Lat, center.Lon) / 1000.0
			score -= math.Min(28, distKm*0.25)
		}

		candidates = append(candidates, scoredRoute{
			item: models.LineSearchResult{
				FeedID:      feedID,
				City:        cfg.City,
				Operator:    cfg.Operator,
				RouteID:     routeID,
				Line:        lineLabel,
				LongName:    rMeta.LongName,
				VehicleType: vType,
				LiveCount:   liveCount,
				Center:      center,
			},
			score: score,
		})
	}

	sqliteRouteScanned := make(map[string]struct{})
	if s.sqliteStore != nil && s.sqliteStore.Enabled() {
		sqlFeedSet := make(map[string]struct{}, len(feedsToLoad)+len(gtfspkg.PriorityPrewarmFeedIDs))
		for _, fid := range feedsToLoad {
			sqlFeedSet[fid] = struct{}{}
		}
		for _, fid := range gtfspkg.PriorityPrewarmFeedIDs {
			sqlFeedSet[fid] = struct{}{}
		}
		for feedID := range sqlFeedSet {
			cfg := s.getFeed(feedID)
			if cfg == nil || !s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL) {
				continue
			}
			sqliteRouteScanned[feedID] = struct{}{}
			cityNorm := normalizeStopName(cfg.City)
			opNorm := normalizeStopName(cfg.Operator)
			nonCityTok := ""
			for _, tok := range tokens {
				if !strings.Contains(cityNorm, tok) && !strings.Contains(opNorm, tok) {
					nonCityTok = tok
					break
				}
			}
			filterTok := nonCityTok
			if filterTok == "" {
				filterTok = mainToken
			}
			sqlRoutes, err := s.sqliteStore.SearchRoutes(feedID, filterTok, nonCityTok == "", 60)
			if err != nil {
				continue
			}
			for _, r := range sqlRoutes {
				scoreRouteEntry(feedID, cfg, cityNorm, opNorm, r.RouteID, r.Meta, nil)
			}
		}
	}

	for _, ent := range s.staticCache.Entries() {
		feedID, idx := ent.key, ent.val
		if idx == nil {
			continue
		}
		if _, done := sqliteRouteScanned[feedID]; done {
			continue
		}
		cfg := s.getFeed(feedID)
		if cfg == nil {
			continue
		}
		cityNorm := normalizeStopName(cfg.City)
		opNorm := normalizeStopName(cfg.Operator)
		for routeID, rMeta := range idx.Routes {
			scoreRouteEntry(feedID, cfg, cityNorm, opNorm, routeID, rMeta, idx)
		}
	}

	sort.SliceStable(candidates, func(i, j int) bool {
		if candidates[i].score != candidates[j].score {
			return candidates[i].score > candidates[j].score
		}
		if candidates[i].item.Line != candidates[j].item.Line {
			return candidates[i].item.Line < candidates[j].item.Line
		}
		return candidates[i].item.FeedID < candidates[j].item.FeedID
	})

	if len(candidates) > limit {
		candidates = candidates[:limit]
	}
	out := make([]models.LineSearchResult, len(candidates))
	for i, c := range candidates {
		out[i] = c.item
	}
	return out, nil
}

// FindStopsNear returns nearby stops sorted by distance, reserving hub slots for rail, metro, and intercity coaches.
func (s *Service) FindStopsNear(
	ctx context.Context,
	lat, lon, maxRadiusMeters float64,
	limit int,
	includeNationalRail bool,
) ([]models.NearbyStopPin, error) {
	return s.findStopsNearWithOptions(ctx, lat, lon, maxRadiusMeters, limit, includeNationalRail, maxRadiusMeters)
}

func resolveSQLiteStopType(
	row gtfspkg.SqliteStopRow,
	baseID string,
	cfg *config.TransitFeedConfig,
	overrides map[string]models.VehicleType,
) models.VehicleType {
	vType := cfg.DefaultType
	if overrides != nil {
		if ov, ok := overrides[row.StopID]; ok {
			return ov
		}
		if ov, ok := overrides[baseID]; ok {
			return ov
		}
	}
	if row.IsMetro {
		return models.VehicleMetro
	}
	return vType
}

func (s *Service) findStopsNearWithOptions(
	ctx context.Context,
	lat, lon, maxRadiusMeters float64,
	limit int,
	includeNationalRail bool,
	urbanRadiusMeters float64,
) ([]models.NearbyStopPin, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if maxRadiusMeters <= 0 {
		maxRadiusMeters = 900
	}
	if urbanRadiusMeters <= 0 {
		urbanRadiusMeters = maxRadiusMeters
	}
	if limit <= 0 {
		limit = 16
	}

	degLat := math.Max(0.02, maxRadiusMeters/111_000.0)
	degLon := math.Max(0.03, maxRadiusMeters/75_000.0)
	feedSet := make(map[string]struct{})
	for _, fid := range s.discoverFeedsForBBox(models.BoundingBox{
		MinLat: lat - degLat,
		MaxLat: lat + degLat,
		MinLon: lon - degLon,
		MaxLon: lon + degLon,
	}) {
		feedSet[fid] = struct{}{}
	}

	if includeNationalRail {
		s.mu.RLock()
		for _, railID := range []string{"italia-trenitalia", "italia-italo", "fr-sncf", "fr-trenitalia"} {
			if _, ok := s.feedsByID[railID]; ok {
				feedSet[railID] = struct{}{}
			}
		}
		for fid, cfg := range s.feedsByID {
			if isIntercityCoachFeed(fid, cfg) {
				feedSet[fid] = struct{}{}
			}
		}
		s.mu.RUnlock()
	}

	feedIDs := make([]string, 0, len(feedSet))
	for fid := range feedSet {
		feedIDs = append(feedIDs, fid)
	}
	sort.Strings(feedIDs)
	if len(feedIDs) > 24 {
		feedIDs = feedIDs[:24]
	}

	var wg sync.WaitGroup
	for _, fid := range feedIDs {
		cfg := s.getFeed(fid)
		if cfg == nil {
			continue
		}
		if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(fid, cfg.StaticGTFSURL) && !s.staticCache.Has(fid) {
			continue
		}
		wg.Add(1)
		go func(c *config.TransitFeedConfig) {
			defer wg.Done()
			_, _ = s.loadStaticIndex(ctx, c)
		}(cfg)
	}
	wg.Wait()

	var rawList []models.NearbyStopPin
	appendCandidate := func(feedID, stopID string, meta gtfspkg.GtfsStopMeta, vType models.VehicleType, cfg *config.TransitFeedConfig) {
		if math.Abs(meta.Lat-lat) > degLat*1.2 || math.Abs(meta.Lon-lon) > degLon*1.2 {
			return
		}
		d := geo.HaversineMeters(lat, lon, meta.Lat, meta.Lon)
		if d > maxRadiusMeters {
			return
		}
		isCoach := isIntercityCoachFeed(feedID, cfg)
		if vType != models.VehicleTrain && !isCoach && d > urbanRadiusMeters {
			return
		}
		rawList = append(rawList, models.NearbyStopPin{
			MapStopPin: models.MapStopPin{
				StopID:      stopID,
				StopCode:    meta.Code,
				StopName:    meta.Name,
				Desc:        meta.Desc,
				FeedID:      feedID,
				VehicleType: vType,
				Lat:         meta.Lat,
				Lon:         meta.Lon,
			},
			DistanceMeters: math.Round(d),
		})
	}

	for _, feedID := range feedIDs {
		cfg := s.getFeed(feedID)
		if cfg == nil {
			continue
		}
		idx, _ := s.staticCache.Get(feedID)
		if idx == nil && s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL) {
			if rows, err := s.sqliteStore.QueryStopsInBBox(feedID, lat-degLat*1.2, lat+degLat*1.2, lon-degLon*1.2, lon+degLon*1.2); err == nil {
				s.mu.RLock()
				overrides := s.stopTypeOverrides[feedID]
				s.mu.RUnlock()
				for _, row := range rows {
					if rePlatformSubStop.MatchString(row.StopID) {
						continue
					}
					baseID := canonicalStationBaseID(row.StopID)
					if ((row.Meta.LocationType != nil && *row.Meta.LocationType == 1) || reStationWrapperStop.MatchString(row.StopID)) && baseID != row.StopID {
						if baseRow, _ := s.sqliteStore.GetStop(feedID, baseID); baseRow != nil {
							continue
						}
					}
					vType := resolveSQLiteStopType(row, baseID, cfg, overrides)
					appendCandidate(feedID, row.StopID, row.Meta, vType, cfg)
				}
				continue
			}
		}
		if idx == nil {
			continue
		}
		for stopID, meta := range idx.Stops {
			if rePlatformSubStop.MatchString(stopID) {
				continue
			}
			baseID := canonicalStationBaseID(stopID)
			if ((meta.LocationType != nil && *meta.LocationType == 1) || reStationWrapperStop.MatchString(stopID)) && baseID != stopID {
				if _, exists := idx.Stops[baseID]; exists {
					continue
				}
			}
			vType := s.resolveStopVehicleType(feedID, stopID, meta.Name, cfg, idx)
			appendCandidate(feedID, stopID, meta, vType, cfg)
		}
	}

	sort.SliceStable(rawList, func(i, j int) bool {
		if rawList[i].DistanceMeters != rawList[j].DistanceMeters {
			return rawList[i].DistanceMeters < rawList[j].DistanceMeters
		}
		return rawList[i].StopID < rawList[j].StopID
	})

	dedupPush := func(target *[]models.NearbyStopPin, item models.NearbyStopPin) bool {
		normItem := normalizeStopName(item.StopName)
		for _, p := range *target {
			if p.FeedID == item.FeedID && p.VehicleType == item.VehicleType &&
				normalizeStopName(p.StopName) == normItem &&
				geo.HaversineMeters(p.Lat, p.Lon, item.Lat, item.Lon) < 70 {
				return false
			}
		}
		*target = append(*target, item)
		return true
	}

	picked := make([]models.NearbyStopPin, 0, limit)
	if includeNationalRail || limit >= 10 {
		railQuota := 2
		if includeNationalRail {
			railQuota = (limit + 1) / 2
			if railQuota > 8 {
				railQuota = 8
			}
		}
		railAdded := 0
		for _, item := range rawList {
			if item.VehicleType != models.VehicleTrain {
				continue
			}
			if dedupPush(&picked, item) {
				railAdded++
				if railAdded >= railQuota {
					break
				}
			}
		}
		metroQuota := (limit + 3) / 4
		if metroQuota > 3 {
			metroQuota = 3
		}
		metroAdded := 0
		for _, item := range rawList {
			if item.VehicleType != models.VehicleMetro {
				continue
			}
			if dedupPush(&picked, item) {
				metroAdded++
				if metroAdded >= metroQuota {
					break
				}
			}
		}
		if includeNationalRail {
			coachQuota := (limit + 4) / 5
			if coachQuota > 3 {
				coachQuota = 3
			}
			coachAdded := 0
			for _, item := range rawList {
				if !isIntercityCoachFeed(item.FeedID, s.getFeed(item.FeedID)) {
					continue
				}
				if dedupPush(&picked, item) {
					coachAdded++
					if coachAdded >= coachQuota {
						break
					}
				}
			}
		}
	}

	for _, item := range rawList {
		if len(picked) >= limit {
			break
		}
		dedupPush(&picked, item)
	}

	sort.SliceStable(picked, func(i, j int) bool {
		return picked[i].DistanceMeters < picked[j].DistanceMeters
	})
	return picked, nil
}

// QueryTransitItineraries computes direct, 1-transfer, and 2-transfer (Urban <-> Rail/Coach <-> Urban)
// GTFS + RT itineraries with live delay/early coincidence checks and Pareto pruning.
func (s *Service) QueryTransitItineraries(
	ctx context.Context,
	from, to models.TripPlannerPoint,
	departureMs int64,
	opts TransitQueryOptions,
) ([]models.TripOption, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	straightDistM := geo.HaversineMeters(from.Lat, from.Lon, to.Lat, to.Lon)
	if straightDistM < 80 {
		return []models.TripOption{}, nil
	}

	arriveByMs := opts.ArriveByMs
	isLongTrip := straightDistM >= 12_000
	isIntercity := straightDistM >= 35_000
	includeRail := isLongTrip || straightDistM >= 4_500

	originRadius := 1_250.0
	destRadius := 1_250.0
	if isIntercity {
		originRadius = 15_000
		destRadius = 15_000
	} else if isLongTrip {
		originRadius = 5_500
		destRadius = 5_500
	} else if includeRail {
		originRadius = 3_600
		destRadius = 3_600
	}
	urbanCap := 1_250.0
	if isLongTrip {
		urbanCap = 1_450
	}

	effectiveDepMs := departureMs
	if arriveByMs != nil {
		anchorMin := int64(120)
		if isLongTrip {
			anchorMin = 240
		}
		effectiveDepMs = *arriveByMs - anchorMin*60_000
	}

	var nearOriginRaw, nearDestRaw []models.NearbyStopPin
	var nearWg sync.WaitGroup
	nearWg.Add(2)
	go func() {
		defer nearWg.Done()
		nearOriginRaw, _ = s.findStopsNearWithOptions(ctx, from.Lat, from.Lon, originRadius, 22, includeRail, urbanCap)
	}()
	go func() {
		defer nearWg.Done()
		nearDestRaw, _ = s.findStopsNearWithOptions(ctx, to.Lat, to.Lon, destRadius, 22, includeRail, urbanCap)
	}()
	nearWg.Wait()

	cleanRailEndpointKey := func(raw string) string {
		s0 := reCleanRailParens.ReplaceAllString(raw, "")
		s0 = reCleanRailSep.ReplaceAllString(s0, "")
		s1 := expandItalianStopQuery(normalizeBasePlaceName(s0))
		s1 = reCleanSanta.ReplaceAllString(s1, "s")
		s1 = reCleanCentrale.ReplaceAllString(s1, "centrale")
		s1 = reCleanPorta.ReplaceAllString(s1, "porta")
		return strings.TrimSpace(reMultiSpace.ReplaceAllString(s1, " "))
	}

	lockNamedRailEndpoint := func(pt models.TripPlannerPoint, stops []models.NearbyStopPin) []models.NearbyStopPin {
		var filtered []models.NearbyStopPin
		if opts.RailOnly {
			for _, st := range stops {
				if st.VehicleType == models.VehicleTrain {
					filtered = append(filtered, st)
				}
			}
		} else {
			filtered = stops
		}
		if strings.TrimSpace(pt.Name) == "" {
			return filtered
		}
		targetKey := cleanRailEndpointKey(pt.Name)
		if len(targetKey) < 4 {
			return filtered
		}
		var targetTokens []string
		for _, t := range strings.Fields(targetKey) {
			if len(t) >= 2 {
				targetTokens = append(targetTokens, t)
			}
		}
		matchesStation := func(stopName string) bool {
			sKey := cleanRailEndpointKey(stopName)
			if sKey == "" {
				return false
			}
			if sKey == targetKey {
				return true
			}
			if len(targetTokens) >= 2 {
				return strings.Contains(sKey, targetKey) || strings.Contains(targetKey, sKey)
			}
			return false
		}
		hasExactLocalRailHub := false
		for _, st := range filtered {
			if st.VehicleType == models.VehicleTrain && st.DistanceMeters <= 450 && matchesStation(st.StopName) {
				hasExactLocalRailHub = true
				break
			}
		}
		if !hasExactLocalRailHub {
			return filtered
		}
		out := make([]models.NearbyStopPin, 0, len(filtered))
		for _, st := range filtered {
			if st.VehicleType != models.VehicleTrain || (st.DistanceMeters <= 550 && matchesStation(st.StopName)) {
				out = append(out, st)
			}
		}
		return out
	}

	nearOrigin := lockNamedRailEndpoint(from, nearOriginRaw)
	nearDest := lockNamedRailEndpoint(to, nearDestRaw)
	if len(nearOrigin) == 0 || len(nearDest) == 0 {
		return []models.TripOption{}, nil
	}

	nowReal := time.Now().UnixMilli()
	isLiveQueryWindow := effectiveDepMs <= nowReal+5*3600_000
	railHintsByStopName := make(map[string]map[string]ViaggiatrenoTrainHint)
	if isLiveQueryWindow && s.allowViaggiatreno &&
		from.Lat >= 35 && from.Lat <= 48 && from.Lon >= 6 && from.Lon <= 19 {
		railNameSet := make(map[string]struct{})
		origCnt := 0
		for _, st := range nearOrigin {
			if st.VehicleType == models.VehicleTrain && origCnt < 4 {
				railNameSet[st.StopName] = struct{}{}
				origCnt++
			}
		}
		destCnt := 0
		for _, st := range nearDest {
			if st.VehicleType == models.VehicleTrain && destCnt < 4 {
				railNameSet[st.StopName] = struct{}{}
				destCnt++
			}
		}
		var hintMu sync.Mutex
		var hintWg sync.WaitGroup
		for name := range railNameSet {
			hintWg.Add(1)
			go func(stName string) {
				defer hintWg.Done()
				hints := s.viaggiatreno.GetStationTrainHints(ctx, stName)
				if len(hints) > 0 {
					hintMu.Lock()
					railHintsByStopName[stName] = hints
					hintMu.Unlock()
				}
			}(name)
		}
		hintWg.Wait()
	}

	windowEndMs := effectiveDepMs + int64(150)*60_000
	if arriveByMs != nil {
		windowEndMs = *arriveByMs
	} else if isLongTrip {
		windowEndMs = effectiveDepMs + int64(240)*60_000
	}

	type schedStopHit struct {
		stop                models.NearbyStopPin
		feedID              string
		cfg                 *config.TransitFeedConfig
		tripID              string
		routeID             string
		line                string
		operator            string
		vehicleType         models.VehicleType
		headsign            string
		timeMs              int64
		scheduledMs         int64
		delaySec            *int
		seq                 *int
		isLive              bool
		vehicleID           string
		shapeID             string
		platformLabel       string
		scheduledPlatform   string
		confirmedPlatform   string
		isPlatformConfirmed *bool
	}

	applyRailLiveHint := func(hit *schedStopHit) bool {
		if !isLiveQueryWindow || hit.vehicleType != models.VehicleTrain {
			return true
		}
		if hit.scheduledMs > effectiveDepMs+8*3600_000 {
			return true
		}
		hints := railHintsByStopName[hit.stop.StopName]
		if len(hints) == 0 {
			return true
		}
		hint, ok := matchViaggiatrenoHint(hints, hit.line, hit.vehicleID, hit.tripID)
		if !ok {
			return true
		}
		if (hit.feedID == "italia-italo" || strings.Contains(strings.ToLower(hit.operator), "italo")) &&
			hint.Category != "" && !regexp.MustCompile(`(?i)^(?:AV|ITA|NTV|ITALO)$`).MatchString(hint.Category) {
			return true
		}
		if hint.ScheduledTimeMs != nil && math.Abs(float64(*hint.ScheduledTimeMs-hit.scheduledMs)) > 25*60_000 {
			return true
		}
		if hint.Cancelled {
			return false
		}
		if hint.ConfirmedPlatform != "" {
			hit.confirmedPlatform = hint.ConfirmedPlatform
			hit.platformLabel = hint.ConfirmedPlatform
			hit.isPlatformConfirmed = boolPtr(true)
		}
		if hint.ScheduledPlatform != "" {
			hit.scheduledPlatform = hint.ScheduledPlatform
			if hit.confirmedPlatform == "" {
				hit.platformLabel = hint.ScheduledPlatform
				hit.isPlatformConfirmed = boolPtr(false)
			}
		} else if hit.platformLabel == "" && hint.Platform != "" {
			hit.platformLabel = formatViaggiatrenoPlatform(hint.Platform)
			hit.isPlatformConfirmed = boolPtr(hint.IsPlatformConfirmed)
		}
		if hint.Category != "" && reRailGenericCategory.MatchString(strings.TrimSpace(hit.line)) {
			hit.line = hint.Category
		}
		if hint.DelaySec != nil && math.Abs(float64(*hint.DelaySec)) <= 4*3600 {
			if hit.delaySec == nil || (*hint.DelaySec != 0 && !hit.isLive) {
				d := *hint.DelaySec
				hit.delaySec = &d
				hit.timeMs = hit.scheduledMs + int64(d)*1000
				hit.isLive = true
			}
		}
		return true
	}

	collectWindowHits := func(stops []models.NearbyStopPin, minMs, maxMs int64) []schedStopHit {
		byFeed := make(map[string][]models.NearbyStopPin)
		for _, st := range stops {
			byFeed[st.FeedID] = append(byFeed[st.FeedID], st)
		}

		var hitsMu sync.Mutex
		var hits []schedStopHit
		var feedWg sync.WaitGroup

		for fid, stopList := range byFeed {
			feedWg.Add(1)
			go func(feedID string, sList []models.NearbyStopPin) {
				defer feedWg.Done()
				cfg := s.getFeed(feedID)
				if cfg == nil {
					return
				}

				var idx *gtfspkg.CompactGtfsIndex
				var tuFeed *cachedTripUpdatesFeed
				var loadWg sync.WaitGroup
				loadWg.Add(2)
				go func() {
					defer loadWg.Done()
					idx, _ = s.loadStaticIndex(ctx, cfg)
				}()
				go func() {
					defer loadWg.Done()
					tuFeed, _ = s.loadTripUpdates(ctx, cfg)
				}()
				loadWg.Wait()

				stopMap := make(map[string]models.NearbyStopPin, len(sList))
				for _, st := range sList {
					stopMap[st.StopID] = st
				}
				seenFeedTripStop := make(map[string]struct{})
				var localHits []schedStopHit

				s.mu.RLock()
				schedProvider := s.scheduledStopProviders[feedID]
				s.mu.RUnlock()
				schedProviderCovered := make(map[string]struct{})

				if schedProvider != nil {
					tz := ""
					if idx != nil {
						tz = idx.AgencyTimezone
					}
					dayInfo := gtfspkg.GetZonedDayInfo(tz, minMs)
					probeTimes := []int64{minMs}
					if maxMs > dayInfo.MidnightEpochMs+82_800_000 {
						probeTimes = append(probeTimes, dayInfo.TomorrowMidnightEpochMs+6*3600_000)
					}
					for _, st := range sList {
						for _, probeMs := range probeTimes {
							rows := schedProvider(st.StopID, feedID, probeMs)
							if len(rows) > 0 {
								schedProviderCovered[st.StopID] = struct{}{}
							}
							for _, row := range rows {
								tMsPtr := firstNonNilInt64(row.RealTimeMs, row.ScheduledTimeMs)
								if tMsPtr == nil {
									continue
								}
								tMs := *tMsPtr
								if tMs < minMs || tMs > maxMs {
									continue
								}
								if row.IsCancelled != nil && *row.IsCancelled {
									continue
								}
								tid := row.TripID
								if tid == "" {
									tid = fmt.Sprintf("%s:%s:%d", feedID, st.StopID, tMs)
								}
								if reNTVMultiLeg.MatchString(strings.TrimSpace(tid)) {
									continue
								}
								k := fmt.Sprintf("%s|%s|%d", st.StopID, tid, tMs)
								if _, dup := seenFeedTripStop[k]; dup {
									continue
								}
								seenFeedTripStop[k] = struct{}{}

								var tMeta *gtfspkg.GtfsTripMeta
								if idx != nil {
									if tm, ok := idx.Trips[tid]; ok {
										tMeta = &tm
									}
								}
								routeID := row.Line
								shapeID := ""
								headsign := row.Destination
								if tMeta != nil {
									if tMeta.RouteID != "" {
										routeID = tMeta.RouteID
									}
									shapeID = tMeta.ShapeID
									if headsign == "" {
										headsign = tMeta.Headsign
									}
								}
								schedMs := tMs
								if row.ScheduledTimeMs != nil {
									schedMs = *row.ScheduledTimeMs
								}
								op := row.Operator
								if op == "" {
									op = cfg.Operator
								}
								cand := schedStopHit{
									stop:          st,
									feedID:        feedID,
									cfg:           cfg,
									tripID:        tid,
									routeID:       routeID,
									line:          row.Line,
									operator:      op,
									vehicleType:   row.VehicleType,
									headsign:      headsign,
									timeMs:        tMs,
									scheduledMs:   schedMs,
									delaySec:      row.DelaySec,
									isLive:        row.IsLive != nil && *row.IsLive,
									vehicleID:     row.VehicleID,
									shapeID:       shapeID,
									platformLabel: row.PlatformLabel,
								}
								if applyRailLiveHint(&cand) {
									localHits = append(localHits, cand)
								}
							}
						}
					}
				}

				vehiclesByTrip := make(map[string]models.VehicleRecord)
				if s.store != nil {
					for _, v := range s.store.QueryBBox(
						models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
						[]models.VehicleType{models.VehicleTrain, models.VehicleMetro, models.VehicleTram, models.VehicleBus, models.VehicleShip},
						60_000,
						"",
						false,
					) {
						if v.Meta != nil && v.Meta.TripID != "" && vehicleFeedSource(v) == feedID {
							vehiclesByTrip[v.Meta.TripID] = v
						}
					}
				}

				stopSet := make(map[string]struct{})
				for _, st := range sList {
					if _, covered := schedProviderCovered[st.StopID]; !covered {
						stopSet[st.StopID] = struct{}{}
					}
				}

				tz := ""
				if idx != nil {
					tz = idx.AgencyTimezone
				}
				dayInfo := gtfspkg.GetZonedDayInfo(tz, minMs)
				var activeTodaySet map[string]struct{}
				var hasCalToday bool
				if idx != nil {
					activeTodaySet, hasCalToday = gtfspkg.GetActiveServiceIDsForDate(idx, dayInfo.Today, dayInfo.WeekdayIdx)
				}

				var schedByStop map[string]map[string]staticStopArrivalEntry
				if len(stopSet) > 0 && (cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(cfg.StaticGTFSURL) || s.hasCachedStopSchedules(feedID, stopSet)) {
					schedByStop = s.loadStaticStopTimesForStops(ctx, cfg, stopSet)
					type daySpec struct {
						midnightEpochMs int64
						activeServices  map[string]struct{}
						hasCal          bool
						isNextDay       bool
					}
					daySpecs := []daySpec{
						{
							midnightEpochMs: dayInfo.MidnightEpochMs,
							activeServices:  activeTodaySet,
							hasCal:          hasCalToday,
							isNextDay:       false,
						},
					}
					if maxMs > dayInfo.MidnightEpochMs+82_800_000 {
						var activeTom map[string]struct{}
						var hasTom bool
						if idx != nil {
							activeTom, hasTom = gtfspkg.GetActiveServiceIDsForDate(idx, dayInfo.Tomorrow, dayInfo.TomorrowWeekdayIdx)
						}
						daySpecs = append(daySpecs, daySpec{
							midnightEpochMs: dayInfo.TomorrowMidnightEpochMs,
							activeServices:  activeTom,
							hasCal:          hasTom,
							isNextDay:       true,
						})
					}

					for _, ds := range daySpecs {
						for sid, byTrip := range schedByStop {
							st, okSt := stopMap[sid]
							if !okSt {
								continue
							}
							for tid, entry := range byTrip {
								if ds.isNextDay && entry.sec >= 86_400 {
									continue
								}
								if reNTVMultiLeg.MatchString(strings.TrimSpace(tid)) {
									continue
								}
								var tMeta *gtfspkg.GtfsTripMeta
								if idx != nil {
									if tm, ok := idx.Trips[tid]; ok {
										tMeta = &tm
									}
								}
								if ds.hasCal {
									if tMeta == nil || tMeta.ServiceID == "" {
										continue
									}
									if _, okSvc := ds.activeServices[tMeta.ServiceID]; !okSvc {
										continue
									}
								}
								schedMs := ds.midnightEpochMs + int64(entry.sec)*1000
								applyLive := isLiveQueryWindow && !ds.isNextDay && schedMs <= effectiveDepMs+8*3600_000

								var tuEntry *cachedTripUpdateEntry
								if applyLive && tuFeed != nil {
									tuEntry = tuFeed.byTripId[tid]
								}
								if tuEntry != nil && tuEntry.isCancelled {
									continue
								}
								var tuMatch *cachedTripUpdateStop
								if tuEntry != nil {
									for ui := range tuEntry.stopUpdates {
										if tuEntry.stopUpdates[ui].stopID == sid {
											tuMatch = &tuEntry.stopUpdates[ui]
											break
										}
									}
								}

								var rawDelay *int
								if tuMatch != nil && tuMatch.delaySec != nil {
									rawDelay = tuMatch.delaySec
								} else if tuEntry != nil {
									rawDelay = tuEntry.delaySec
								}
								var delaySec *int
								if rawDelay != nil && math.Abs(float64(*rawDelay)) <= 4*3600 {
									d := *rawDelay
									delaySec = &d
								}
								var validTuArr *int64
								if tuMatch != nil && tuMatch.arrivalTimeMs != nil && math.Abs(float64(*tuMatch.arrivalTimeMs-schedMs)) <= 4*3600_000 {
									v := *tuMatch.arrivalTimeMs
									validTuArr = &v
								}
								rtMs := schedMs
								if validTuArr != nil {
									rtMs = *validTuArr
								} else if delaySec != nil {
									rtMs = schedMs + int64(*delaySec)*1000
								}

								if rtMs < minMs && schedMs < minMs {
									continue
								}
								if rtMs > maxMs+30*60_000 {
									continue
								}
								if rtMs > maxMs && schedMs > maxMs {
									continue
								}

								var rMeta *gtfspkg.GtfsRouteMeta
								if tMeta != nil && idx != nil {
									if rm, okR := idx.Routes[tMeta.RouteID]; okR {
										rMeta = &rm
									}
								}
								rawShort := "?"
								longName := ""
								var routeType *int
								if rMeta != nil {
									if rMeta.ShortName != "" {
										rawShort = rMeta.ShortName
									}
									longName = rMeta.LongName
									routeType = rMeta.RouteType
								} else if tMeta != nil && tMeta.RouteID != "" {
									rawShort = tMeta.RouteID
								}

								line, vType := classifyRouteMetaWithFallback(cfg, rawShort, longName, routeType, st.VehicleType)
								liveV, hasLiveV := vehiclesByTrip[tid]
								if !applyLive {
									hasLiveV = false
								}
								effType := vType
								if hasLiveV {
									effType = liveV.Type
								}
								isTrainMode := effType == models.VehicleTrain || cfg.DefaultType == models.VehicleTrain
								rawTrainNum := ""
								if isTrainMode {
									liveVID := ""
									if hasLiveV {
										liveVID = liveV.ID
									}
									rawTrainNum = extractRailTrainNumber(tid, liveVID)
								}
								displayLine := line
								if rawTrainNum != "" && reRailBrandPrefix.MatchString(strings.TrimSpace(line)) && !strings.Contains(line, rawTrainNum) {
									displayLine = strings.ToUpper(strings.TrimSpace(line)) + " " + rawTrainNum
								}

								k := fmt.Sprintf("%s|%s|%d", sid, tid, schedMs)
								if _, dup := seenFeedTripStop[k]; dup {
									continue
								}
								seenFeedTripStop[k] = struct{}{}
								seenFeedTripStop[sid+"|"+tid] = struct{}{}

								op := cfg.Operator
								liveVID := ""
								if hasLiveV {
									liveVID = liveV.ID
									if liveV.Meta != nil && liveV.Meta.Operator != "" {
										op = liveV.Meta.Operator
									}
								}
								headsign := ""
								shapeID := ""
								routeID := rawShort
								if tMeta != nil {
									headsign = tMeta.Headsign
									shapeID = tMeta.ShapeID
									if tMeta.RouteID != "" {
										routeID = tMeta.RouteID
									}
								}
								if headsign == "" {
									headsign = longName
								}

								cand := schedStopHit{
									stop:        st,
									feedID:      feedID,
									cfg:         cfg,
									tripID:      tid,
									routeID:     routeID,
									line:        displayLine,
									operator:    op,
									vehicleType: effType,
									headsign:    headsign,
									timeMs:      rtMs,
									scheduledMs: schedMs,
									delaySec:    delaySec,
									seq:         entry.seq,
									isLive:      hasLiveV || (tuEntry != nil && (delaySec != nil || validTuArr != nil)),
									vehicleID:   liveVID,
									shapeID:     shapeID,
								}
								if !applyLive || applyRailLiveHint(&cand) {
									localHits = append(localHits, cand)
								}
							}
						}
					}
				}

				if isLiveQueryWindow && tuFeed != nil {
					for _, st := range sList {
						for _, m := range tuFeed.byStopId[st.StopID] {
							entry := m.entry
							if entry.tripID == "" || entry.isCancelled {
								continue
							}
							stu := entry.stopUpdates[m.stopIdx]
							if stu.isSkipped || stu.arrivalTimeMs == nil {
								continue
							}
							rawDelay := stu.delaySec
							if rawDelay == nil {
								rawDelay = entry.delaySec
							}
							if rawDelay != nil && math.Abs(float64(*rawDelay)) > 4*3600 {
								continue
							}
							arrMs := *stu.arrivalTimeMs
							schedMs := arrMs
							if rawDelay != nil {
								schedMs = arrMs - int64(*rawDelay)*1000
							}
							if arrMs < minMs && schedMs < minMs {
								continue
							}
							if arrMs > maxMs && schedMs > maxMs {
								continue
							}
							k := st.StopID + "|" + entry.tripID
							if _, dup := seenFeedTripStop[k]; dup {
								continue
							}
							seenFeedTripStop[k] = struct{}{}

							var tMeta *gtfspkg.GtfsTripMeta
							if idx != nil {
								if tm, ok := idx.Trips[entry.tripID]; ok {
									tMeta = &tm
								}
							}
							if hasCalToday && tMeta != nil && tMeta.ServiceID != "" {
								if _, okSvc := activeTodaySet[tMeta.ServiceID]; !okSvc {
									continue
								}
							}
							if schedByStop != nil {
								if byTrip, okB := schedByStop[st.StopID]; okB {
									if _, hasStatic := byTrip[entry.tripID]; hasStatic {
										continue
									}
								}
							}

							rID := entry.routeID
							if rID == "" && tMeta != nil {
								rID = tMeta.RouteID
							}
							var rMeta *gtfspkg.GtfsRouteMeta
							if rID != "" && idx != nil {
								if rm, okR := idx.Routes[rID]; okR {
									rMeta = &rm
								}
							}
							rawShort := rID
							longName := ""
							var routeType *int
							if rMeta != nil {
								if rMeta.ShortName != "" {
									rawShort = rMeta.ShortName
								}
								longName = rMeta.LongName
								routeType = rMeta.RouteType
							}
							if rawShort == "" {
								rawShort = "?"
							}
							line, vType := classifyRouteMetaWithFallback(cfg, rawShort, longName, routeType, st.VehicleType)
							liveV, hasLiveV := vehiclesByTrip[entry.tripID]
							effType := vType
							if hasLiveV {
								effType = liveV.Type
							}
							rawTrainNum := ""
							if effType == models.VehicleTrain || cfg.DefaultType == models.VehicleTrain {
								liveVID := ""
								if hasLiveV {
									liveVID = liveV.ID
								}
								rawTrainNum = extractRailTrainNumber(entry.tripID, liveVID)
							}
							displayLine := line
							if rawTrainNum != "" && reRailBrandPrefix.MatchString(strings.TrimSpace(line)) && !strings.Contains(line, rawTrainNum) {
								displayLine = strings.ToUpper(strings.TrimSpace(line)) + " " + rawTrainNum
							}
							seqVal := m.stopIdx + 1
							if stu.sequence != nil {
								seqVal = *stu.sequence
							}
							op := cfg.Operator
							liveVID := ""
							if hasLiveV {
								liveVID = liveV.ID
								if liveV.Meta != nil && liveV.Meta.Operator != "" {
									op = liveV.Meta.Operator
								}
							}
							headsign := ""
							shapeID := ""
							if tMeta != nil {
								headsign = tMeta.Headsign
								shapeID = tMeta.ShapeID
							}
							if headsign == "" {
								headsign = longName
							}
							cand := schedStopHit{
								stop:        st,
								feedID:      feedID,
								cfg:         cfg,
								tripID:      entry.tripID,
								routeID:     firstNonEmptyStr(rID, rawShort),
								line:        displayLine,
								operator:    op,
								vehicleType: effType,
								headsign:    headsign,
								timeMs:      arrMs,
								scheduledMs: schedMs,
								delaySec:    rawDelay,
								seq:         &seqVal,
								isLive:      true,
								vehicleID:   liveVID,
								shapeID:     shapeID,
							}
							if applyRailLiveHint(&cand) {
								localHits = append(localHits, cand)
							}
						}
					}
				}

				if len(localHits) > 0 {
					hitsMu.Lock()
					hits = append(hits, localHits...)
					hitsMu.Unlock()
				}
			}(fid, stopList)
		}
		feedWg.Wait()
		return hits
	}

	destAheadMin := 150 + 180
	if straightDistM >= 100_000 {
		destAheadMin = 14 * 60
	} else if isLongTrip {
		destAheadMin = 240 + 180
	}
	destAheadMs := int64(destAheadMin) * 60_000
	minTransitSec := 0.0
	if straightDistM >= 35_000 {
		minTransitSec = math.Floor(straightDistM / (260.0 / 3.6))
	}
	destMinMs := effectiveDepMs + int64(math.Max(60_000, minTransitSec*1000))
	if arriveByMs != nil {
		destMinMs = effectiveDepMs - 3*60_000
	}

	var originHits, destHits []schedStopHit
	var winWg sync.WaitGroup
	winWg.Add(2)
	go func() {
		defer winWg.Done()
		originHits = collectWindowHits(nearOrigin, effectiveDepMs-3*60_000, windowEndMs)
	}()
	go func() {
		defer winWg.Done()
		destHits = collectWindowHits(nearDest, destMinMs, effectiveDepMs+destAheadMs)
	}()
	winWg.Wait()

	if arriveByMs == nil && len(originHits) < 4 {
		windowEndMs = effectiveDepMs + 10*3600_000
		ahead2 := destAheadMs
		if ahead2 < 12*3600_000 {
			ahead2 = 12 * 3600_000
		}
		var wg2 sync.WaitGroup
		wg2.Add(2)
		go func() {
			defer wg2.Done()
			originHits = collectWindowHits(nearOrigin, effectiveDepMs-3*60_000, windowEndMs)
		}()
		go func() {
			defer wg2.Done()
			destHits = collectWindowHits(nearDest, destMinMs, effectiveDepMs+ahead2)
		}()
		wg2.Wait()
	}

	if len(originHits) == 0 || len(destHits) == 0 {
		return []models.TripOption{}, nil
	}

	resolveStopLiveTiming := func(feedID, tripID, stopID string, schedMs int64, fallbackDelay *int) (int64, *int, bool) {
		if !isLiveQueryWindow || schedMs > effectiveDepMs+10*3600_000 {
			return schedMs, nil, false
		}
		tuFeed, okTU := s.tripUpdatesCache.Get(feedID)
		var tuEntry *cachedTripUpdateEntry
		if okTU && tuFeed != nil {
			tuEntry = tuFeed.byTripId[tripID]
		}
		var stu *cachedTripUpdateStop
		if tuEntry != nil {
			for i := range tuEntry.stopUpdates {
				if tuEntry.stopUpdates[i].stopID == stopID {
					stu = &tuEntry.stopUpdates[i]
					break
				}
			}
		}
		var rawDelay *int
		if stu != nil && stu.delaySec != nil {
			rawDelay = stu.delaySec
		} else if tuEntry != nil && tuEntry.delaySec != nil {
			rawDelay = tuEntry.delaySec
		} else {
			rawDelay = fallbackDelay
		}
		var delaySec *int
		if rawDelay != nil && math.Abs(float64(*rawDelay)) <= 4*3600 {
			d := *rawDelay
			delaySec = &d
		}
		var validArr *int64
		if stu != nil && stu.arrivalTimeMs != nil && math.Abs(float64(*stu.arrivalTimeMs-schedMs)) <= 4*3600_000 {
			v := *stu.arrivalTimeMs
			validArr = &v
		}
		liveMs := schedMs
		if validArr != nil {
			liveMs = *validArr
		} else if delaySec != nil {
			liveMs = schedMs + int64(*delaySec)*1000
		}
		isLive := (tuEntry != nil || stu != nil) && (delaySec != nil || validArr != nil)
		return liveMs, delaySec, isLive
	}

	buildTransitLeg := func(
		board schedStopHit,
		alightLat, alightLon float64,
		alightName, alightStopID string,
		alightTimeMs int64,
		alightScheduledMs *int64,
		alightDelaySec *int,
		boardLiveNote string,
	) models.TripLeg {
		idx, _ := s.staticCache.Get(board.feedID)
		batchMap := s.loadBatchTripStopTimes(ctx, board.cfg, map[string]struct{}{board.tripID: {}})
		stopRows := batchMap[board.tripID]

		var intermediateStops []models.LegIntermediateStop
		boardRowIdx, alightRowIdx := -1, -1
		for i, r := range stopRows {
			if r.stopID == board.stop.StopID && boardRowIdx < 0 {
				boardRowIdx = i
			}
			if r.stopID == alightStopID {
				alightRowIdx = i
			}
		}
		if boardRowIdx >= 0 && alightRowIdx > boardRowIdx && idx != nil {
			for i := boardRowIdx; i <= alightRowIdx; i++ {
				if sm, ok := idx.Stops[stopRows[i].stopID]; ok {
					intermediateStops = append(intermediateStops, models.LegIntermediateStop{
						StopID: stopRows[i].stopID,
						Name:   sm.Name,
						Lat:    sm.Lat,
						Lon:    sm.Lon,
					})
				}
			}
		}

		var shape []models.CoordPair
		if board.shapeID != "" && idx != nil {
			if flat, ok := idx.Shapes[board.shapeID]; ok && len(flat) >= 4 {
				full := unpackFloat32Shape(flat)
				shape = SliceShapeBetweenCoords(full, board.stop.Lat, board.stop.Lon, alightLat, alightLon)
			}
		}
		if len(shape) < 2 && s.allowNetworkGeometry &&
			(board.vehicleType == models.VehicleTrain || board.vehicleType == models.VehicleTram || board.vehicleType == models.VehicleBus) {
			isRail := board.vehicleType == models.VehicleTrain
			var waypoints []models.CoordPair
			if len(intermediateStops) >= 2 {
				waypoints = make([]models.CoordPair, len(intermediateStops))
				for i, st := range intermediateStops {
					waypoints[i] = models.CoordPair{st.Lat, st.Lon}
				}
			} else {
				waypoints = []models.CoordPair{
					{board.stop.Lat, board.stop.Lon},
					{alightLat, alightLon},
				}
			}
			snapKey := fmt.Sprintf("plan:%s:%s:%s:%s:%.4f,%.4f", board.feedID, board.vehicleType, board.line, board.stop.StopID, alightLat, alightLon)
			snapTimeout := 1200 * time.Millisecond
			maxWp := 14
			if isRail {
				snapTimeout = 2600 * time.Millisecond
				maxWp = 12
			}
			snapped := s.routeGeometry.SnapStopsToNetwork(ctx, snapKey, board.vehicleType, waypoints, SnapOptions{
				AllowSegmentedFallback: boolPtr(isRail),
				MaxWaypoints:           maxWp,
				Timeout:                snapTimeout,
			})
			if len(snapped) >= 2 {
				shape = snapped
			}
		}
		if len(shape) < 2 && len(intermediateStops) >= 2 {
			shape = make([]models.CoordPair, len(intermediateStops))
			for i, st := range intermediateStops {
				shape[i] = models.CoordPair{st.Lat, st.Lon}
			}
		}
		if len(shape) < 2 {
			shape = []models.CoordPair{
				{board.stop.Lat, board.stop.Lon},
				{alightLat, alightLon},
			}
		}

		distM := 0.0
		for i := 1; i < len(shape); i++ {
			distM += geo.HaversineMeters(shape[i-1][0], shape[i-1][1], shape[i][0], shape[i][1])
		}
		if distM < 1 {
			distM = geo.HaversineMeters(board.stop.Lat, board.stop.Lon, alightLat, alightLon)
		}

		boardDelta := board.delaySec
		alightingDelta := alightDelaySec
		if alightingDelta == nil {
			alightingDelta = boardDelta
		}
		liveTimingStatus := classifyLiveTimingStatus(boardDelta, false)
		liveNote := boardLiveNote
		if liveNote == "" && boardDelta != nil {
			mins := int(math.Round(float64(*boardDelta) / 60.0))
			if mins >= 1 {
				liveNote = fmt.Sprintf("Ritardo live +%d min", mins)
			} else if mins <= -1 {
				liveNote = fmt.Sprintf("In anticipo %d min", mins)
			}
		}

		schedArrMs := alightTimeMs
		if alightScheduledMs != nil {
			schedArrMs = *alightScheduledMs
		}
		durSec := math.Max(60, math.Round(float64(alightTimeMs-board.timeMs)/1000.0))

		var stopCountPtr *int
		var interOut []models.LegIntermediateStop
		if len(intermediateStops) >= 2 {
			sc := len(intermediateStops) - 1
			stopCountPtr = &sc
			interOut = intermediateStops
		}
		canInspect := board.vehicleID != "" || (board.isLive && board.feedID != "" && board.tripID != "")

		return models.TripLeg{
			Mode:                 "transit",
			VehicleType:          board.vehicleType,
			FromName:             board.stop.StopName,
			ToName:               alightName,
			FromLat:              board.stop.Lat,
			FromLon:              board.stop.Lon,
			ToLat:                alightLat,
			ToLon:                alightLon,
			DistanceMeters:       math.Round(distM),
			DurationSec:          durSec,
			DepartureMs:          int64Ptr(board.timeMs),
			ArrivalMs:            int64Ptr(alightTimeMs),
			ScheduledDepartureMs: int64Ptr(board.scheduledMs),
			ScheduledArrivalMs:   int64Ptr(schedArrMs),
			BoardingDeltaSec:     boardDelta,
			AlightingDeltaSec:    alightingDelta,
			LiveTimingStatus:     liveTimingStatus,
			LiveNote:             liveNote,
			Line:                 board.line,
			Operator:             board.operator,
			Source:               board.feedID,
			Headsign:             board.headsign,
			StopCount:            stopCountPtr,
			IntermediateStops:    interOut,
			DelaySec:             boardDelta,
			IsLive:               boolPtr(board.isLive),
			VehicleID:            board.vehicleID,
			TripID:               board.tripID,
			CanInspectLive:       boolPtr(canInspect),
			PlatformLabel:        board.platformLabel,
			ScheduledPlatform:    board.scheduledPlatform,
			ConfirmedPlatform:    board.confirmedPlatform,
			IsPlatformConfirmed:  board.isPlatformConfirmed,
			Shape:                shape,
		}
	}

	makeWalkLeg := func(fromLat, fromLon float64, fromName string, toLat, toLon float64, toName string, acc *PlatformAccessEstimate) *models.TripLeg {
		_, walkDist, walkDur := estimateWalkMetrics(fromLat, fromLon, toLat, toLon)
		extraSec := 0
		extraDist := 0
		var note string
		if acc != nil {
			extraSec = acc.ExtraDurationSec
			extraDist = acc.ExtraDistanceM
			note = acc.Note
		}
		totalDur := walkDur + extraSec
		totalDist := walkDist + extraDist
		if walkDist <= 0 && extraSec < 45 {
			return nil
		}
		if totalDur <= 0 {
			return nil
		}
		if extraSec >= 45 && totalDist < 40 {
			totalDist = 40
		}
		liveNote := ""
		if extraSec >= 45 {
			liveNote = note
		}
		return &models.TripLeg{
			Mode:           "walk",
			FromName:       fromName,
			ToName:         toName,
			FromLat:        fromLat,
			FromLon:        fromLon,
			ToLat:          toLat,
			ToLon:          toLon,
			DistanceMeters: float64(totalDist),
			DurationSec:    float64(totalDur),
			LiveNote:       liveNote,
			Shape: []models.CoordPair{
				{fromLat, fromLon},
				{toLat, toLon},
			},
		}
	}

	destByTrip := make(map[string][]schedStopHit, len(destHits))
	for _, d := range destHits {
		k := d.feedID + "|" + d.tripID
		destByTrip[k] = append(destByTrip[k], d)
	}

	type thirdRailBridge struct {
		railBoardHit      schedStopHit
		railAlightLat     float64
		railAlightLon     float64
		railAlightName    string
		railAlightStopID  string
		railAlightMs      int64
		railAlightSchedMs int64
		railAlightDelay   *int
		railEntryAcc      *PlatformAccessEstimate
		railExitAcc       *PlatformAccessEstimate
	}

	type midBridgeInfo struct {
		firstAlightLat      float64
		firstAlightLon      float64
		firstAlightName     string
		firstAlightStopID   string
		firstAlightMs       int64
		firstAlightSchedMs  int64
		firstAlightDelay    *int
		secondBoardHit      schedStopHit
		transferAcc         *PlatformAccessEstimate
		thirdRailBridge     *thirdRailBridge
	}

	type candidatePlan struct {
		key                string
		totalArrMs         int64
		walkSecTotal       int
		transfers          int
		isDirect           bool
		oHit               schedStopHit
		dHit               schedStopHit
		boardingNote       string
		coincidenceSummary *models.CoincidenceSummary
		walkStartAcc       *PlatformAccessEstimate
		walkEndAcc         *PlatformAccessEstimate
		midBridge          *midBridgeInfo
	}

	missedEarlyByLine := make(map[string]int64)
	var directCandidates []candidatePlan

	for _, o := range originHits {
		_, _, walkStartDur := estimateWalkMetrics(from.Lat, from.Lon, o.stop.Lat, o.stop.Lon)
		oIdx, _ := s.staticCache.Get(o.feedID)
		walkStartAcc := EstimateStationEndpointAccess(oIdx, o.stop.StopID, o.stop.StopName, o.vehicleType, from.Lat, from.Lon, "entry", o.platformLabel)
		walkStartSec := walkStartDur + walkStartAcc.ExtraDurationSec
		minCatchMs := effectiveDepMs + int64(walkStartSec)*1000
		slackSec := walkStartSec
		if walkStartSec >= 90 {
			slackSec -= 15
		}
		if slackSec < 0 {
			slackSec = 0
		}
		slackBoardMs := effectiveDepMs + int64(slackSec)*1000

		if o.timeMs < slackBoardMs {
			if o.scheduledMs >= minCatchMs-30_000 && o.delaySec != nil && *o.delaySec <= -45 {
				lineK := "dir|" + o.feedID + "|" + o.line
				if prev, exists := missedEarlyByLine[lineK]; !exists || o.scheduledMs < prev {
					missedEarlyByLine[lineK] = o.scheduledMs
				}
			}
			continue
		}

		for _, d := range destByTrip[o.feedID+"|"+o.tripID] {
			schedRideMs := d.scheduledMs - o.scheduledMs
			if schedRideMs < 45_000 {
				schedRideMs = 45_000
			}
			minRideMs := int64(math.Max(45_000, float64(schedRideMs)*0.45))
			if d.timeMs <= o.timeMs+minRideMs {
				continue
			}
			if o.seq != nil && d.seq != nil && *d.seq <= *o.seq {
				continue
			}
			_, _, walkEndDur := estimateWalkMetrics(d.stop.Lat, d.stop.Lon, to.Lat, to.Lon)
			dIdx, _ := s.staticCache.Get(d.feedID)
			walkEndAcc := EstimateStationEndpointAccess(dIdx, d.stop.StopID, d.stop.StopName, d.vehicleType, to.Lat, to.Lon, "exit", "")
			walkEndSec := walkEndDur + walkEndAcc.ExtraDurationSec
			totalArrMs := d.timeMs + int64(walkEndSec)*1000
			if arriveByMs != nil && totalArrMs > *arriveByMs+60_000 {
				continue
			}

			var boardingNote string
			var coinc *models.CoincidenceSummary
			if o.scheduledMs < minCatchMs && o.timeMs >= slackBoardMs && o.delaySec != nil && *o.delaySec >= 60 {
				dMin := int(math.Round(float64(*o.delaySec) / 60.0))
				boardingNote = fmt.Sprintf("In ritardo +%d min → riesci a prenderlo!", dMin)
				coinc = &models.CoincidenceSummary{
					Status:    "rescued",
					Headline:  fmt.Sprintf("%s in ritardo (+%dm) → lo prendi in tempo alle %s", o.line, dMin, formatRomeClock(o.timeMs)),
					Transfers: []models.TransferSyncInfo{},
				}
			} else if o.delaySec != nil && *o.delaySec <= -45 {
				eMin := int(math.Abs(math.Round(float64(*o.delaySec) / 60.0)))
				slackLeftSec := int(math.Round(float64(o.timeMs-minCatchMs) / 1000.0))
				if slackLeftSec <= 120 {
					boardingNote = fmt.Sprintf("In anticipo -%d min · affrettati!", eMin)
				} else {
					boardingNote = fmt.Sprintf("In anticipo -%d min · arrivo anticipato", eMin)
				}
			}

			wsAccCopy := walkStartAcc
			weAccCopy := walkEndAcc
			directCandidates = append(directCandidates, candidatePlan{
				key:                "dir|" + o.feedID + "|" + o.line,
				totalArrMs:         totalArrMs,
				walkSecTotal:       walkStartSec + walkEndSec,
				transfers:          0,
				isDirect:           true,
				oHit:               o,
				dHit:               d,
				boardingNote:       boardingNote,
				coincidenceSummary: coinc,
				walkStartAcc:       &wsAccCopy,
				walkEndAcc:         &weAccCopy,
			})
		}
	}

	if arriveByMs != nil {
		sort.SliceStable(directCandidates, func(i, j int) bool {
			if directCandidates[i].oHit.timeMs != directCandidates[j].oHit.timeMs {
				return directCandidates[i].oHit.timeMs > directCandidates[j].oHit.timeMs
			}
			return directCandidates[i].totalArrMs < directCandidates[j].totalArrMs
		})
	} else {
		sort.SliceStable(directCandidates, func(i, j int) bool {
			score := func(c candidatePlan) float64 {
				pen := 0.0
				if c.walkSecTotal > 1080 {
					pen = float64(c.walkSecTotal-1080) * 3_500
				}
				return float64(c.totalArrMs) + pen
			}
			return score(directCandidates[i]) < score(directCandidates[j])
		})
	}

	bestDirectByLine := make(map[string]candidatePlan)
	var extraDirectByTrip []candidatePlan
	seenDirectTrips := make(map[string]struct{})
	keptDepTimes := make(map[string][]int64)

	for _, cand := range directCandidates {
		physKey := cand.oHit.feedID + "|" + cand.oHit.tripID
		if _, dup := seenDirectTrips[physKey]; dup {
			continue
		}
		seenDirectTrips[physKey] = struct{}{}

		minSpacingMs := int64(15 * 60_000)
		if cand.oHit.vehicleType == models.VehicleTrain {
			minSpacingMs = 5 * 60_000
		}
		if _, exists := bestDirectByLine[cand.key]; !exists {
			if earlierMissedMs, hasMissed := missedEarlyByLine[cand.key]; hasMissed && cand.coincidenceSummary == nil {
				cand.coincidenceSummary = &models.CoincidenceSummary{
					Status:    "missed",
					Headline:  fmt.Sprintf("%s delle %s partito in anticipo → presa corsa delle %s", cand.oHit.line, formatRomeClock(earlierMissedMs), formatRomeClock(cand.oHit.timeMs)),
					Transfers: []models.TransferSyncInfo{},
				}
			}
			bestDirectByLine[cand.key] = cand
			keptDepTimes[cand.key] = []int64{cand.oHit.timeMs}
		} else if len(extraDirectByTrip) < 16 {
			prevDeps := keptDepTimes[cand.key]
			tooClose := false
			for _, t := range prevDeps {
				diff := cand.oHit.timeMs - t
				if diff < 0 {
					diff = -diff
				}
				if diff < minSpacingMs {
					tooClose = true
					break
				}
			}
			if !tooClose {
				keptDepTimes[cand.key] = append(prevDeps, cand.oHit.timeMs)
				cCopy := cand
				cCopy.key = cand.key + "|" + cand.oHit.tripID
				extraDirectByTrip = append(extraDirectByTrip, cCopy)
			}
		}
		if len(bestDirectByLine) >= 10 && len(extraDirectByTrip) >= 16 {
			break
		}
	}

	pickBalancedHits := func(pool []schedStopHit, isOut bool) []schedStopHit {
		filtered := make([]schedStopHit, 0, len(pool))
		for _, o := range pool {
			if isOut {
				_, _, wStartSec := estimateWalkMetrics(from.Lat, from.Lon, o.stop.Lat, o.stop.Lon)
				sl := wStartSec
				if wStartSec >= 90 {
					sl -= 15
				}
				if sl < 0 {
					sl = 0
				}
				if o.timeMs < effectiveDepMs+int64(sl)*1000 {
					continue
				}
			}
			filtered = append(filtered, o)
		}

		closestStopPerTrip := make(map[string]schedStopHit)
		for _, h := range filtered {
			tk := h.feedID + "|" + h.tripID
			prev, ok := closestStopPerTrip[tk]
			if !ok || h.stop.DistanceMeters < prev.stop.DistanceMeters {
				closestStopPerTrip[tk] = h
			}
		}

		dedupByMinute := make(map[string]schedStopHit)
		for _, h := range closestStopPerTrip {
			minSlot := int64(math.Round(float64(h.scheduledMs) / 60_000.0))
			mk := fmt.Sprintf("%s|%s|%s|%s|%d", h.feedID, h.vehicleType, strings.ToUpper(strings.TrimSpace(h.line)), normalizeStopName(h.headsign), minSlot)
			prev, ok := dedupByMinute[mk]
			if !ok || (h.isLive && !prev.isLive) || (h.isLive == prev.isLive && h.stop.DistanceMeters < prev.stop.DistanceMeters) {
				dedupByMinute[mk] = h
			}
		}

		sorted := make([]schedStopHit, 0, len(dedupByMinute))
		for _, h := range dedupByMinute {
			sorted = append(sorted, h)
		}
		sort.SliceStable(sorted, func(i, j int) bool {
			if arriveByMs != nil && !isOut {
				return sorted[i].timeMs > sorted[j].timeMs
			}
			return sorted[i].timeMs < sorted[j].timeMs
		})

		isLongDistanceRail := func(h schedStopHit) bool {
			if h.vehicleType != models.VehicleTrain {
				return false
			}
			l := strings.ToUpper(strings.TrimSpace(h.line))
			parts := strings.Fields(l)
			firstTok := ""
			if len(parts) > 0 {
				firstTok = parts[0]
			}
			if regexp.MustCompile(`^(FR|FA|FB|IC|ICN|EC|EN|ITALO|FRECCIAROSSA|FRECCIARGENTO|FRECCIABIANCA|INTERCITY)`).MatchString(l) ||
				reRailCategoryOnly.MatchString(firstTok) ||
				(isIntercity && strings.HasPrefix(l, "RV")) {
				return true
			}
			return false
		}

		longDistCap := 200
		regionalCap := 180
		metroCap := 20
		surfaceCap := 44
		if isIntercity {
			longDistCap = 450
			regionalCap = 350
		}
		if isLongTrip {
			metroCap = 48
			surfaceCap = 72
		}

		var longRailHits, regRailHits, metroHits []schedStopHit
		surfaceByCorridor := make(map[string][]schedStopHit)
		var corridorOrder []string
		windowBucketCount := make(map[string]int)

		for _, h := range sorted {
			switch h.vehicleType {
			case models.VehicleTrain:
				isLd := isLongDistanceRail(h)
				winMs := int64(25 * 60_000)
				maxPerBucket := 3
				if isLd {
					winMs = 15 * 60_000
					maxPerBucket = 4
				}
				winBucket := h.timeMs / winMs
				rk := fmt.Sprintf("%s|%s|%s|%d", h.feedID, h.routeID, normalizeStopName(h.headsign), winBucket)
				if windowBucketCount[rk] >= maxPerBucket {
					continue
				}
				windowBucketCount[rk]++
				if isLd {
					if len(longRailHits) < longDistCap {
						longRailHits = append(longRailHits, h)
					}
				} else if len(regRailHits) < regionalCap {
					regRailHits = append(regRailHits, h)
				}
			case models.VehicleMetro:
				winBucket := h.timeMs / (15 * 60_000)
				mk := fmt.Sprintf("%s|%s|%s|%d", h.feedID, h.line, h.headsign, winBucket)
				maxM := 1
				if isOut {
					maxM = 2
				}
				if windowBucketCount[mk] >= maxM {
					continue
				}
				windowBucketCount[mk]++
				if len(metroHits) < metroCap {
					metroHits = append(metroHits, h)
				}
			default:
				corrKey := fmt.Sprintf("%s|%s|%s", h.feedID, h.line, normalizeStopName(h.headsign))
				list, exists := surfaceByCorridor[corrKey]
				if !exists {
					corridorOrder = append(corridorOrder, corrKey)
				}
				maxS := 4
				if isOut {
					maxS = 6
				}
				if len(list) < maxS {
					surfaceByCorridor[corrKey] = append(list, h)
				}
			}
		}

		var surfaceHits []schedStopHit
		for sCursor := 0; len(surfaceHits) < surfaceCap; sCursor++ {
			pushed := false
			for _, ck := range corridorOrder {
				list := surfaceByCorridor[ck]
				if sCursor < len(list) {
					surfaceHits = append(surfaceHits, list[sCursor])
					pushed = true
					if len(surfaceHits) >= surfaceCap {
						break
					}
				}
			}
			if !pushed {
				break
			}
		}

		out := make([]schedStopHit, 0, len(longRailHits)+len(regRailHits)+len(metroHits)+len(surfaceHits))
		out = append(out, longRailHits...)
		out = append(out, regRailHits...)
		out = append(out, metroHits...)
		out = append(out, surfaceHits...)
		return out
	}

	var transferPlans []candidatePlan
	hasRailCandidate := false
	for _, st := range nearOrigin {
		if st.VehicleType == models.VehicleTrain || isIntercityCoachFeed(st.FeedID, s.getFeed(st.FeedID)) {
			hasRailCandidate = true
			break
		}
	}
	if !hasRailCandidate {
		for _, st := range nearDest {
			if st.VehicleType == models.VehicleTrain || isIntercityCoachFeed(st.FeedID, s.getFeed(st.FeedID)) {
				hasRailCandidate = true
				break
			}
		}
	}

	if len(bestDirectByLine) < 5 || isLongTrip || hasRailCandidate {
		pickedOut := pickBalancedHits(originHits, true)
		pickedIn := pickBalancedHits(destHits, false)

		byFeedTrips := make(map[*config.TransitFeedConfig]map[string]struct{})
		for _, h := range pickedOut {
			set, ok := byFeedTrips[h.cfg]
			if !ok {
				set = make(map[string]struct{})
				byFeedTrips[h.cfg] = set
			}
			set[h.tripID] = struct{}{}
		}
		for _, h := range pickedIn {
			set, ok := byFeedTrips[h.cfg]
			if !ok {
				set = make(map[string]struct{})
				byFeedTrips[h.cfg] = set
			}
			set[h.tripID] = struct{}{}
		}

		var batchWg sync.WaitGroup
		for cfg, tids := range byFeedTrips {
			batchWg.Add(1)
			go func(c *config.TransitFeedConfig, t map[string]struct{}) {
				defer batchWg.Done()
				_ = s.loadBatchTripStopTimes(ctx, c, t)
			}(cfg, tids)
		}
		batchWg.Wait()

		type outReachNode struct {
			oHit       schedStopHit
			stopID     string
			name       string
			lat        float64
			lon        float64
			arrMs      int64
			schedArrMs int64
			delaySec   *int
		}

		gridBuckets := make(map[string][]outReachNode)
		outByStopID := make(map[string][]outReachNode)

		for _, oHit := range pickedOut {
			idx, _ := s.staticCache.Get(oHit.feedID)
			rows, okRows := s.tripStopTimesCache.Get(oHit.feedID + ":" + oHit.tripID)
			if idx == nil || !okRows || len(rows) < 2 {
				continue
			}
			boardIdx := -1
			if oHit.seq != nil {
				for i, r := range rows {
					if r.stopID == oHit.stop.StopID && r.sequence == *oHit.seq {
						boardIdx = i
						break
					}
				}
			}
			if boardIdx < 0 {
				for i, r := range rows {
					if r.stopID == oHit.stop.StopID {
						boardIdx = i
						break
					}
				}
			}
			if boardIdx < 0 {
				continue
			}
			boardSec := rows[boardIdx].arrivalSec

			for i := boardIdx + 1; i < len(rows); i++ {
				row := rows[i]
				sm, okSm := idx.Stops[row.stopID]
				if !okSm {
					continue
				}
				if boardSec != nil && row.arrivalSec != nil && *row.arrivalSec < *boardSec {
					continue
				}
				deltaSec := (i - boardIdx) * 90
				if boardSec != nil && row.arrivalSec != nil {
					d := *row.arrivalSec - *boardSec
					if d < 60 {
						d = 60
					}
					deltaSec = d
				}
				schedArrMs := oHit.scheduledMs + int64(deltaSec)*1000
				liveMs, dSec, _ := resolveStopLiveTiming(oHit.feedID, oHit.tripID, row.stopID, schedArrMs, oHit.delaySec)
				minHopMs := int64(math.Max(30_000, float64(deltaSec)*450))
				if liveMs <= oHit.timeMs+minHopMs {
					continue
				}
				node := outReachNode{
					oHit:       oHit,
					stopID:     row.stopID,
					name:       sm.Name,
					lat:        sm.Lat,
					lon:        sm.Lon,
					arrMs:      liveMs,
					schedArrMs: schedArrMs,
					delaySec:   dSec,
				}
				cell := fmt.Sprintf("%d:%d", int(math.Round(sm.Lat*140)), int(math.Round(sm.Lon*140)))
				gridBuckets[cell] = append(gridBuckets[cell], node)
				outByStopID[row.stopID] = append(outByStopID[row.stopID], node)
			}
		}

		type missedTransferInfo struct {
			missedBoardMs      int64
			scheduledMarginSec int
			liveMarginSec      int
			stopName           string
			reason             string
		}
		bestTransferByCombo := make(map[string]candidatePlan)
		missedTransfersByCombo := make(map[string]missedTransferInfo)

		for _, dHit := range pickedIn {
			idx, _ := s.staticCache.Get(dHit.feedID)
			rows, okRows := s.tripStopTimesCache.Get(dHit.feedID + ":" + dHit.tripID)
			if idx == nil || !okRows || len(rows) < 2 {
				continue
			}
			alightIdx := -1
			if dHit.seq != nil {
				for i, r := range rows {
					if r.stopID == dHit.stop.StopID && r.sequence == *dHit.seq {
						alightIdx = i
						break
					}
				}
			}
			if alightIdx < 0 {
				for i, r := range rows {
					if r.stopID == dHit.stop.StopID {
						alightIdx = i
						break
					}
				}
			}
			if alightIdx <= 0 {
				continue
			}
			alightSec := rows[alightIdx].arrivalSec

			for j := 0; j < alightIdx; j++ {
				row := rows[j]
				sm, okSm := idx.Stops[row.stopID]
				if !okSm {
					continue
				}
				if alightSec != nil && row.arrivalSec != nil && *row.arrivalSec > *alightSec {
					continue
				}
				deltaSec := (alightIdx - j) * 90
				if alightSec != nil && row.arrivalSec != nil {
					d := *alightSec - *row.arrivalSec
					if d < 60 {
						d = 60
					}
					deltaSec = d
				}
				leg2SchedBoardMs := dHit.scheduledMs - int64(deltaSec)*1000
				leg2LiveBoardMs, rtBoard2Delay, _ := resolveStopLiveTiming(dHit.feedID, dHit.tripID, row.stopID, leg2SchedBoardMs, dHit.delaySec)
				if leg2LiveBoardMs <= effectiveDepMs {
					continue
				}
				minHop2Ms := int64(math.Max(45_000, float64(deltaSec)*450))
				if dHit.timeMs <= leg2LiveBoardMs+minHop2Ms {
					continue
				}

				baseLatC := int(math.Round(sm.Lat * 140))
				baseLonC := int(math.Round(sm.Lon * 140))
				nearbyOut := append([]outReachNode(nil), outByStopID[row.stopID]...)
				for dLatC := -1; dLatC <= 1; dLatC++ {
					for dLonC := -1; dLonC <= 1; dLonC++ {
						if bucket := gridBuckets[fmt.Sprintf("%d:%d", baseLatC+dLatC, baseLonC+dLonC)]; len(bucket) > 0 {
							nearbyOut = append(nearbyOut, bucket...)
						}
					}
				}

				for _, outNode := range nearbyOut {
					if outNode.oHit.feedID == dHit.feedID && outNode.oHit.tripID == dHit.tripID {
						continue
					}
					isRailConn := outNode.oHit.vehicleType == models.VehicleTrain || dHit.vehicleType == models.VehicleTrain
					if !isRailConn && outNode.oHit.line == dHit.line && outNode.oHit.feedID == dHit.feedID {
						continue
					}

					transferDistM := 0.0
					if !(outNode.stopID == row.stopID && outNode.oHit.feedID == dHit.feedID) {
						transferDistM = geo.HaversineMeters(outNode.lat, outNode.lon, sm.Lat, sm.Lon)
					}
					maxTransferM := 420.0
					if isRailConn {
						maxTransferM = 780
					}
					if transferDistM > maxTransferM {
						continue
					}

					oNodeIdx, _ := s.staticCache.Get(outNode.oHit.feedID)
					transferAcc := EstimateTransferPlatformAccess(
						oNodeIdx, idx,
						outNode.stopID, row.stopID,
						outNode.name, sm.Name,
						outNode.lat, outNode.lon,
						sm.Lat, sm.Lon,
						outNode.oHit.vehicleType, dHit.vehicleType,
						outNode.oHit.feedID == dHit.feedID,
						"", dHit.platformLabel,
					)
					groundWalkSec := 0
					if transferDistM > 0 {
						groundWalkSec = int(math.Round(transferDistM/1.25)) + 20
					}
					var transferWalkSec int
					if transferDistM == 0 {
						if transferAcc.ExtraDurationSec > 0 {
							transferWalkSec = transferAcc.ExtraDurationSec
						} else {
							transferWalkSec = 30
						}
					} else if transferAcc.Source == "gtfs_pathways" && outNode.oHit.feedID == dHit.feedID {
						transferWalkSec = groundWalkSec
						if transferAcc.ExtraDurationSec > transferWalkSec {
							transferWalkSec = transferAcc.ExtraDurationSec
						}
					} else {
						transferWalkSec = groundWalkSec + transferAcc.ExtraDurationSec
					}
					transferWalkMs := int64(transferWalkSec) * 1000

					rawSchedGapSec := int(math.Round(float64(leg2SchedBoardMs-outNode.schedArrMs) / 1000.0))
					rawLiveGapSec := int(math.Round(float64(leg2LiveBoardMs-outNode.arrMs) / 1000.0))
					scheduledMarginSec := int(math.Round(float64(leg2SchedBoardMs-(outNode.schedArrMs+transferWalkMs)) / 1000.0))
					liveMarginSec := int(math.Round(float64(leg2LiveBoardMs-(outNode.arrMs+transferWalkMs)) / 1000.0))

					var comboKey string
					if isRailConn {
						comboKey = fmt.Sprintf("x1|%s|%s->%s|%s", outNode.oHit.feedID, outNode.oHit.tripID, dHit.feedID, dHit.tripID)
					} else {
						comboKey = fmt.Sprintf("x1|%s->%s", outNode.oHit.line, dHit.line)
					}

					majorHub := isRailConn && (IsMajorRailStation(outNode.name, oNodeIdx, outNode.stopID) || IsMajorRailStation(sm.Name, idx, row.stopID))
					isImpossibleTransfer := rawLiveGapSec < 60 || (transferDistM > 150 && liveMarginSec < 60)
					wasScheduledViable := rawSchedGapSec >= 60 && (transferDistM <= 150 || scheduledMarginSec >= 60)

					if isImpossibleTransfer {
						if wasScheduledViable && leg2SchedBoardMs > effectiveDepMs {
							leg1LateMin := 0
							if outNode.delaySec != nil && *outNode.delaySec >= 45 {
								leg1LateMin = int(math.Round(float64(*outNode.delaySec) / 60.0))
							}
							leg2EarlyMin := 0
							if rtBoard2Delay != nil && *rtBoard2Delay <= -45 {
								leg2EarlyMin = int(math.Abs(math.Round(float64(*rtBoard2Delay) / 60.0)))
							}
							reason := "margine live insufficiente"
							if leg1LateMin > 0 && leg2EarlyMin > 0 {
								reason = fmt.Sprintf("%s +%dm & %s -%dm", outNode.oHit.line, leg1LateMin, dHit.line, leg2EarlyMin)
							} else if leg1LateMin > 0 {
								reason = fmt.Sprintf("%s in ritardo +%d min", outNode.oHit.line, leg1LateMin)
							} else if leg2EarlyMin > 0 {
								reason = fmt.Sprintf("%s in anticipo -%d min", dHit.line, leg2EarlyMin)
							}
							prevMissed, hasPrev := missedTransfersByCombo[comboKey]
							if !hasPrev || leg2SchedBoardMs < prevMissed.missedBoardMs {
								missedTransfersByCombo[comboKey] = missedTransferInfo{
									missedBoardMs:      leg2SchedBoardMs,
									scheduledMarginSec: scheduledMarginSec,
									liveMarginSec:      liveMarginSec,
									stopName:           sm.Name,
									reason:             reason,
								}
							}
						}
						continue
					}

					maxTransferWaitSec := 55 * 60
					if isIntercity {
						maxTransferWaitSec = 120 * 60
					} else if isRailConn {
						maxTransferWaitSec = 95 * 60
					}
					if liveMarginSec > maxTransferWaitSec {
						continue
					}

					_, _, walkEndDur := estimateWalkMetrics(dHit.stop.Lat, dHit.stop.Lon, to.Lat, to.Lon)
					dIdx, _ := s.staticCache.Get(dHit.feedID)
					walkEndAcc := EstimateStationEndpointAccess(dIdx, dHit.stop.StopID, dHit.stop.StopName, dHit.vehicleType, to.Lat, to.Lon, "exit", "")
					walkEndSec := walkEndDur + walkEndAcc.ExtraDurationSec
					totalArrMs := dHit.timeMs + int64(walkEndSec)*1000
					if arriveByMs != nil && totalArrMs > *arriveByMs+60_000 {
						continue
					}

					walkStartAcc := EstimateStationEndpointAccess(oNodeIdx, outNode.oHit.stop.StopID, outNode.oHit.stop.StopName, outNode.oHit.vehicleType, from.Lat, from.Lon, "entry", outNode.oHit.platformLabel)
					_, _, walkStartDur := estimateWalkMetrics(from.Lat, from.Lon, outNode.oHit.stop.Lat, outNode.oHit.stop.Lon)
					walkStartSec := walkStartDur + walkStartAcc.ExtraDurationSec

					gapMin := int(math.Round(float64(rawLiveGapSec) / 60.0))
					if gapMin < 1 {
						gapMin = 1
					}
					status := "safe"
					note := ""
					switch {
					case scheduledMarginSec < 90 && liveMarginSec >= 90:
						status = "rescued"
						note = fmt.Sprintf("Coincidenza presa grazie al timing live (%d min margine)!", int(math.Round(float64(liveMarginSec)/60.0)))
					case liveMarginSec < 60:
						status = "at_risk"
						note = fmt.Sprintf("Coincidenza molto stretta: %d min tra arrivo e partenza", gapMin)
					case liveMarginSec < 180 || (majorHub && rawLiveGapSec < 360):
						status = "at_risk"
						if majorHub && rawLiveGapSec < 360 {
							note = fmt.Sprintf("Coincidenza stretta in grande stazione (%d min)", gapMin)
						} else {
							mMin := int(math.Round(float64(liveMarginSec) / 60.0))
							if mMin < 1 {
								mMin = 1
							}
							note = fmt.Sprintf("Coincidenza stretta: %d min utili dopo il cambio", mMin)
						}
					case liveMarginSec < 300:
						status = "tight"
						note = fmt.Sprintf("Cambio veloce (%d min di margine)", int(math.Round(float64(liveMarginSec)/60.0)))
					}

					totalWalkSec := walkStartSec + transferWalkSec + walkEndSec
					candScore := float64(totalArrMs) + float64(totalWalkSec)*2_200 + math.Max(0, float64(totalArrMs-outNode.oHit.timeMs))*0.15
					curBest, hasCur := bestTransferByCombo[comboKey]
					curBestScore := math.Inf(1)
					if hasCur {
						curBestScore = float64(curBest.totalArrMs) + float64(curBest.walkSecTotal)*2_200 + math.Max(0, float64(curBest.totalArrMs-curBest.oHit.timeMs))*0.15
					}
					if !hasCur || candScore < curBestScore {
						syncItem := models.TransferSyncInfo{
							FromLine:           outNode.oHit.line,
							ToLine:             dHit.line,
							StopName:           sm.Name,
							ScheduledMarginSec: scheduledMarginSec,
							LiveMarginSec:      liveMarginSec,
							WalkSec:            transferWalkSec,
							Status:             status,
							Note:               note,
						}
						var headline string
						switch status {
						case "rescued":
							headline = fmt.Sprintf("Cambio possibile grazie al live (+%d min): %s → %s a %s", int(math.Round(float64(liveMarginSec)/60.0)), outNode.oHit.line, dHit.line, sm.Name)
						case "at_risk":
							headline = fmt.Sprintf("Cambio stretto (%d min) a %s", gapMin, sm.Name)
						case "tight":
							headline = fmt.Sprintf("Cambio rapido (%d min) a %s", int(math.Round(float64(liveMarginSec)/60.0)), sm.Name)
						default:
							headline = fmt.Sprintf("%d min di cambio a %s", int(math.Round(float64(liveMarginSec)/60.0)), sm.Name)
						}

						wsAccCopy := walkStartAcc
						weAccCopy := walkEndAcc
						trAccCopy := transferAcc
						secHit := dHit
						secHit.stop = models.NearbyStopPin{
							MapStopPin: models.MapStopPin{
								StopID:      row.stopID,
								StopName:    sm.Name,
								StopCode:    sm.Code,
								FeedID:      dHit.feedID,
								VehicleType: dHit.vehicleType,
								Lat:         sm.Lat,
								Lon:         sm.Lon,
							},
							DistanceMeters: 0,
						}
						secHit.timeMs = leg2LiveBoardMs
						secHit.scheduledMs = leg2SchedBoardMs
						secHit.delaySec = rtBoard2Delay
						seqCopy := row.sequence
						secHit.seq = &seqCopy

						bestTransferByCombo[comboKey] = candidatePlan{
							key:          comboKey,
							totalArrMs:   totalArrMs,
							walkSecTotal: totalWalkSec,
							transfers:    1,
							isDirect:     false,
							oHit:         outNode.oHit,
							dHit:         dHit,
							walkStartAcc: &wsAccCopy,
							walkEndAcc:   &weAccCopy,
							coincidenceSummary: &models.CoincidenceSummary{
								Status:    status,
								Headline:  headline,
								Transfers: []models.TransferSyncInfo{syncItem},
							},
							midBridge: &midBridgeInfo{
								firstAlightLat:     outNode.lat,
								firstAlightLon:     outNode.lon,
								firstAlightName:    outNode.name,
								firstAlightStopID:  outNode.stopID,
								firstAlightMs:      outNode.arrMs,
								firstAlightSchedMs: outNode.schedArrMs,
								firstAlightDelay:   outNode.delaySec,
								transferAcc:        &trAccCopy,
								secondBoardHit:     secHit,
							},
						}
					}
				}
			}
		}

		for comboKey, cand := range bestTransferByCombo {
			missed, hasMissed := missedTransfersByCombo[comboKey]
			if hasMissed && cand.midBridge != nil && cand.coincidenceSummary != nil {
				recBoardMs := cand.midBridge.secondBoardHit.timeMs
				if missed.missedBoardMs < recBoardMs {
					cand.coincidenceSummary.Status = "missed"
					cand.coincidenceSummary.Headline = fmt.Sprintf("Coincidenza delle %s persa (%s) → agganciata delle %s", formatRomeClock(missed.missedBoardMs), missed.reason, formatRomeClock(recBoardMs))
					if len(cand.coincidenceSummary.Transfers) > 0 {
						cand.coincidenceSummary.Transfers[0].Status = "missed"
						cand.coincidenceSummary.Transfers[0].ScheduledMarginSec = missed.scheduledMarginSec
						cand.coincidenceSummary.Transfers[0].MissedConnectionTimeMs = int64Ptr(missed.missedBoardMs)
						cand.coincidenceSummary.Transfers[0].RecoveredDepartureMs = int64Ptr(recBoardMs)
						cand.coincidenceSummary.Transfers[0].Note = fmt.Sprintf("%s: recupero automatico sulla corsa delle %s", missed.reason, formatRomeClock(recBoardMs))
					}
					bestTransferByCombo[comboKey] = cand
				}
			}
		}

		x1Plans := make([]candidatePlan, 0, len(bestTransferByCombo))
		for _, c := range bestTransferByCombo {
			x1Plans = append(x1Plans, c)
		}
		sort.SliceStable(x1Plans, func(i, j int) bool {
			return x1Plans[i].totalArrMs < x1Plans[j].totalArrMs
		})
		if len(x1Plans) > 14 {
			x1Plans = x1Plans[:14]
		}
		transferPlans = append(transferPlans, x1Plans...)

		// 2b. Urban <-> Train/Intercity Coach <-> Urban 2-transfer synchronization
		if hasRailCandidate && straightDistM >= 5_500 {
			type railPair struct {
				trainO schedStopHit
				trainD schedStopHit
			}
			var railCorridorPairs []railPair
			for _, tO := range originHits {
				if tO.vehicleType != models.VehicleTrain && !isIntercityCoachFeed(tO.feedID, tO.cfg) {
					continue
				}
				for _, tD := range destByTrip[tO.feedID+"|"+tO.tripID] {
					railSchedMs := tD.scheduledMs - tO.scheduledMs
					if railSchedMs < 120_000 {
						railSchedMs = 120_000
					}
					if tD.timeMs <= tO.timeMs+int64(math.Max(120_000, float64(railSchedMs)*0.45)) {
						continue
					}
					if tO.seq != nil && tD.seq != nil && *tD.seq <= *tO.seq {
						continue
					}
					railCorridorPairs = append(railCorridorPairs, railPair{trainO: tO, trainD: tD})
				}
			}
			sort.SliceStable(railCorridorPairs, func(i, j int) bool {
				return railCorridorPairs[i].trainD.timeMs < railCorridorPairs[j].trainD.timeMs
			})

			type inReachNode struct {
				dHit         schedStopHit
				stopID       string
				name         string
				lat          float64
				lon          float64
				boardMs      int64
				schedBoardMs int64
				delaySec     *int
				seq          *int
			}
			inGridBuckets := make(map[string][]inReachNode)
			for _, dHit := range pickedIn {
				if dHit.vehicleType == models.VehicleTrain {
					continue
				}
				idxIn, _ := s.staticCache.Get(dHit.feedID)
				rowsIn, okRows := s.tripStopTimesCache.Get(dHit.feedID + ":" + dHit.tripID)
				if idxIn == nil || !okRows || len(rowsIn) < 2 {
					continue
				}
				alightIdxIn := -1
				for i, r := range rowsIn {
					if r.stopID == dHit.stop.StopID {
						alightIdxIn = i
						break
					}
				}
				if alightIdxIn <= 0 {
					continue
				}
				alightSecIn := rowsIn[alightIdxIn].arrivalSec
				for j := 0; j < alightIdxIn; j++ {
					r := rowsIn[j]
					smIn, okSm := idxIn.Stops[r.stopID]
					if !okSm {
						continue
					}
					dSec := (alightIdxIn - j) * 90
					if alightSecIn != nil && r.arrivalSec != nil {
						dd := *alightSecIn - *r.arrivalSec
						if dd < 60 {
							dd = 60
						}
						dSec = dd
					}
					sBoardMs := dHit.scheduledMs - int64(dSec)*1000
					liveB, dDelay, _ := resolveStopLiveTiming(dHit.feedID, dHit.tripID, r.stopID, sBoardMs, dHit.delaySec)
					seqC := r.sequence
					node := inReachNode{
						dHit:         dHit,
						stopID:       r.stopID,
						name:         smIn.Name,
						lat:          smIn.Lat,
						lon:          smIn.Lon,
						boardMs:      liveB,
						schedBoardMs: sBoardMs,
						delaySec:     dDelay,
						seq:          &seqC,
					}
					cKey := fmt.Sprintf("%d:%d", int(math.Round(smIn.Lat*220)), int(math.Round(smIn.Lon*220)))
					inGridBuckets[cKey] = append(inGridBuckets[cKey], node)
				}
			}

			seenRailBridge := make(map[string]struct{})
			railBridgeAdded := 0
			pairCap := len(railCorridorPairs)
			if pairCap > 14 {
				pairCap = 14
			}
			for _, rp := range railCorridorPairs[:pairCap] {
				if railBridgeAdded >= 3 {
					break
				}
				trainO, trainD := rp.trainO, rp.trainD
				bLat := int(math.Round(trainO.stop.Lat * 140))
				bLon := int(math.Round(trainO.stop.Lon * 140))
				var feeders []outReachNode
				for dl := -1; dl <= 1; dl++ {
					for dn := -1; dn <= 1; dn++ {
						if bucket := gridBuckets[fmt.Sprintf("%d:%d", bLat+dl, bLon+dn)]; len(bucket) > 0 {
							feeders = append(feeders, bucket...)
						}
					}
				}
				var validFeeders []outReachNode
				for _, f := range feeders {
					if f.oHit.vehicleType == models.VehicleTrain || f.arrMs <= f.oHit.timeMs+30_000 {
						continue
					}
					dM := geo.HaversineMeters(f.lat, f.lon, trainO.stop.Lat, trainO.stop.Lon)
					if dM > 480 {
						continue
					}
					wSec := 60
					if dM > 0 {
						wSec = int(math.Round(dM/1.25)) + 30
					}
					rawGapSec := int(math.Round(float64(trainO.timeMs-f.arrMs) / 1000.0))
					mSec := int(math.Round(float64(trainO.timeMs-(f.arrMs+int64(wSec)*1000)) / 1000.0))
					minOk := mSec >= 60
					if dM <= 150 {
						minOk = rawGapSec >= 60
					}
					if minOk && mSec <= 55*60 {
						validFeeders = append(validFeeders, f)
					}
				}
				sort.SliceStable(validFeeders, func(i, j int) bool {
					dA := geo.HaversineMeters(validFeeders[i].lat, validFeeders[i].lon, trainO.stop.Lat, trainO.stop.Lon)
					dB := geo.HaversineMeters(validFeeders[j].lat, validFeeders[j].lon, trainO.stop.Lat, trainO.stop.Lon)
					if math.Abs(dA-dB) > 80 {
						return dA < dB
					}
					return validFeeders[i].oHit.timeMs > validFeeders[j].oHit.timeMs
				})

				eLat := int(math.Round(trainD.stop.Lat * 220))
				eLon := int(math.Round(trainD.stop.Lon * 220))
				var egresses []inReachNode
				for dl := -1; dl <= 1; dl++ {
					for dn := -1; dn <= 1; dn++ {
						if bucket := inGridBuckets[fmt.Sprintf("%d:%d", eLat+dl, eLon+dn)]; len(bucket) > 0 {
							egresses = append(egresses, bucket...)
						}
					}
				}
				var validEgresses []inReachNode
				for _, eg := range egresses {
					if eg.dHit.timeMs <= eg.boardMs+30_000 {
						continue
					}
					dM := geo.HaversineMeters(trainD.stop.Lat, trainD.stop.Lon, eg.lat, eg.lon)
					if dM > 480 {
						continue
					}
					wSec := 60
					if dM > 0 {
						wSec = int(math.Round(dM/1.25)) + 30
					}
					rawGapSec := int(math.Round(float64(eg.boardMs-trainD.timeMs) / 1000.0))
					mSec := int(math.Round(float64(eg.boardMs-(trainD.timeMs+int64(wSec)*1000)) / 1000.0))
					minOk := mSec >= 60
					if dM <= 150 {
						minOk = rawGapSec >= 60
					}
					if minOk && mSec <= 45*60 {
						validEgresses = append(validEgresses, eg)
					}
				}
				sort.SliceStable(validEgresses, func(i, j int) bool {
					dA := geo.HaversineMeters(trainD.stop.Lat, trainD.stop.Lon, validEgresses[i].lat, validEgresses[i].lon)
					dB := geo.HaversineMeters(trainD.stop.Lat, trainD.stop.Lon, validEgresses[j].lat, validEgresses[j].lon)
					return float64(validEgresses[i].dHit.timeMs)+dA*1.5 < float64(validEgresses[j].dHit.timeMs)+dB*1.5
				})

				if len(validFeeders) == 0 || len(validEgresses) == 0 {
					continue
				}
				bestF := validFeeders[0]
				bestE := validEgresses[0]
				bridgeKey := fmt.Sprintf("r2|%s->%s->%s", bestF.oHit.line, trainO.line, bestE.dHit.line)
				if _, dup := seenRailBridge[bridgeKey]; dup {
					continue
				}
				seenRailBridge[bridgeKey] = struct{}{}

				fIdx, _ := s.staticCache.Get(bestF.oHit.feedID)
				toIdx, _ := s.staticCache.Get(trainO.feedID)
				tdIdx, _ := s.staticCache.Get(trainD.feedID)
				eIdx, _ := s.staticCache.Get(bestE.dHit.feedID)

				w1Dist := geo.HaversineMeters(bestF.lat, bestF.lon, trainO.stop.Lat, trainO.stop.Lon)
				railEntryAcc := EstimateTransferPlatformAccess(fIdx, toIdx, bestF.stopID, trainO.stop.StopID, bestF.name, trainO.stop.StopName, bestF.lat, bestF.lon, trainO.stop.Lat, trainO.stop.Lon, bestF.oHit.vehicleType, trainO.vehicleType, bestF.oHit.feedID == trainO.feedID, "", trainO.platformLabel)
				w1Base := 30
				if w1Dist > 0 {
					w1Base = int(math.Round(w1Dist/1.25)) + 20
				}
				w1Sec := w1Base + railEntryAcc.ExtraDurationSec
				m1LiveSec := int(math.Round(float64(trainO.timeMs-(bestF.arrMs+int64(w1Sec)*1000)) / 1000.0))
				m1SchedSec := int(math.Round(float64(trainO.scheduledMs-(bestF.schedArrMs+int64(w1Sec)*1000)) / 1000.0))

				w2Dist := geo.HaversineMeters(trainD.stop.Lat, trainD.stop.Lon, bestE.lat, bestE.lon)
				railExitAcc := EstimateTransferPlatformAccess(tdIdx, eIdx, trainD.stop.StopID, bestE.stopID, trainD.stop.StopName, bestE.name, trainD.stop.Lat, trainD.stop.Lon, bestE.lat, bestE.lon, trainD.vehicleType, bestE.dHit.vehicleType, trainD.feedID == bestE.dHit.feedID, "", "")
				w2Base := 30
				if w2Dist > 0 {
					w2Base = int(math.Round(w2Dist/1.25)) + 20
				}
				w2Sec := w2Base + railExitAcc.ExtraDurationSec
				m2LiveSec := int(math.Round(float64(bestE.boardMs-(trainD.timeMs+int64(w2Sec)*1000)) / 1000.0))
				m2SchedSec := int(math.Round(float64(bestE.schedBoardMs-(trainD.scheduledMs+int64(w2Sec)*1000)) / 1000.0))

				statusFor := func(schedM, liveM int) string {
					if schedM < 120 && liveM >= 120 {
						return "rescued"
					}
					if liveM < 180 {
						return "at_risk"
					}
					if liveM < 300 {
						return "tight"
					}
					return "safe"
				}
				minM := m1LiveSec
				if m2LiveSec < minM {
					minM = m2LiveSec
				}
				syncStatus := "safe"
				if m1SchedSec < 120 && m1LiveSec >= 120 {
					syncStatus = "rescued"
				} else if minM < 180 {
					syncStatus = "at_risk"
				} else if minM < 300 {
					syncStatus = "tight"
				}

				endWalkAcc := EstimateStationEndpointAccess(eIdx, bestE.dHit.stop.StopID, bestE.dHit.stop.StopName, bestE.dHit.vehicleType, to.Lat, to.Lon, "exit", "")
				startWalkAcc := EstimateStationEndpointAccess(fIdx, bestF.oHit.stop.StopID, bestF.oHit.stop.StopName, bestF.oHit.vehicleType, from.Lat, from.Lon, "entry", bestF.oHit.platformLabel)
				_, _, endDur := estimateWalkMetrics(bestE.dHit.stop.Lat, bestE.dHit.stop.Lon, to.Lat, to.Lon)
				_, _, startDur := estimateWalkMetrics(from.Lat, from.Lon, bestF.oHit.stop.Lat, bestF.oHit.stop.Lon)
				endWalkSec := endDur + endWalkAcc.ExtraDurationSec
				startWalkSec := startDur + startWalkAcc.ExtraDurationSec
				totArrMs := bestE.dHit.timeMs + int64(endWalkSec)*1000
				if arriveByMs != nil && totArrMs > *arriveByMs+60_000 {
					continue
				}

				secHit := bestE.dHit
				secHit.stop = models.NearbyStopPin{
					MapStopPin: models.MapStopPin{
						StopID:      bestE.stopID,
						StopName:    bestE.name,
						FeedID:      bestE.dHit.feedID,
						VehicleType: bestE.dHit.vehicleType,
						Lat:         bestE.lat,
						Lon:         bestE.lon,
					},
				}
				secHit.timeMs = bestE.boardMs
				secHit.scheduledMs = bestE.schedBoardMs
				secHit.delaySec = bestE.delaySec
				secHit.seq = bestE.seq

				transferPlans = append(transferPlans, candidatePlan{
					key:          bridgeKey,
					totalArrMs:   totArrMs,
					walkSecTotal: startWalkSec + w1Sec + w2Sec + endWalkSec,
					transfers:    2,
					isDirect:     false,
					oHit:         bestF.oHit,
					dHit:         bestE.dHit,
					walkStartAcc: &startWalkAcc,
					walkEndAcc:   &endWalkAcc,
					coincidenceSummary: &models.CoincidenceSummary{
						Status:   syncStatus,
						Headline: fmt.Sprintf("Treno %s: %d min e %d min per cambiare", trainO.line, int(math.Round(float64(m1LiveSec)/60.0)), int(math.Round(float64(m2LiveSec)/60.0))),
						Transfers: []models.TransferSyncInfo{
							{
								FromLine:           bestF.oHit.line,
								ToLine:             trainO.line,
								StopName:           trainO.stop.StopName,
								ScheduledMarginSec: m1SchedSec,
								LiveMarginSec:      m1LiveSec,
								WalkSec:            w1Sec,
								Status:             statusFor(m1SchedSec, m1LiveSec),
							},
							{
								FromLine:           trainD.line,
								ToLine:             bestE.dHit.line,
								StopName:           trainD.stop.StopName,
								ScheduledMarginSec: m2SchedSec,
								LiveMarginSec:      m2LiveSec,
								WalkSec:            w2Sec,
								Status:             statusFor(m2SchedSec, m2LiveSec),
							},
						},
					},
					midBridge: &midBridgeInfo{
						firstAlightLat:     bestF.lat,
						firstAlightLon:     bestF.lon,
						firstAlightName:    bestF.name,
						firstAlightStopID:  bestF.stopID,
						firstAlightMs:      bestF.arrMs,
						firstAlightSchedMs: bestF.schedArrMs,
						firstAlightDelay:   bestF.delaySec,
						secondBoardHit:     secHit,
						thirdRailBridge: &thirdRailBridge{
							railBoardHit:      trainO,
							railAlightLat:     trainD.stop.Lat,
							railAlightLon:     trainD.stop.Lon,
							railAlightName:    trainD.stop.StopName,
							railAlightStopID:  trainD.stop.StopID,
							railAlightMs:      trainD.timeMs,
							railAlightSchedMs: trainD.scheduledMs,
							railAlightDelay:   trainD.delaySec,
							railEntryAcc:      &railEntryAcc,
							railExitAcc:       &railExitAcc,
						},
					},
				})
				railBridgeAdded++
			}
		}
	}

	finalDirectCandidates := make([]candidatePlan, 0, len(bestDirectByLine)+len(extraDirectByTrip))
	for _, c := range bestDirectByLine {
		finalDirectCandidates = append(finalDirectCandidates, c)
	}
	finalDirectCandidates = append(finalDirectCandidates, extraDirectByTrip...)

	directTripWalkMap := make(map[string]int)
	for _, d := range finalDirectCandidates {
		w := d.walkSecTotal
		tripKey := d.oHit.feedID + "|" + d.oHit.tripID
		lineArrKey := fmt.Sprintf("%s|%d", strings.ToUpper(strings.TrimSpace(d.oHit.line)), int64(math.Round(float64(d.dHit.timeMs)/120_000.0)))
		if prev, ok := directTripWalkMap[tripKey]; !ok || w < prev {
			directTripWalkMap[tripKey] = w
		}
		if prev, ok := directTripWalkMap[lineArrKey]; !ok || w < prev {
			directTripWalkMap[lineArrKey] = w
		}
	}

	planOriginLeaveMs := func(p candidatePlan) int64 {
		_, _, dur := estimateWalkMetrics(from.Lat, from.Lon, p.oHit.stop.Lat, p.oHit.stop.Lon)
		extra := 0
		if p.walkStartAcc != nil {
			extra = p.walkStartAcc.ExtraDurationSec
		}
		return p.oHit.timeMs - int64(dur+extra)*1000
	}

	var filteredTransferPlansRaw []candidatePlan
	for _, t := range transferPlans {
		tWalk := t.walkSecTotal
		type legRef struct {
			feedID string
			tripID string
			line   string
			arrMs  int64
		}
		arr1 := t.dHit.timeMs
		if t.midBridge != nil {
			arr1 = t.midBridge.firstAlightMs
		}
		legsToCheck := []legRef{{t.oHit.feedID, t.oHit.tripID, t.oHit.line, arr1}}
		if t.midBridge != nil {
			legsToCheck = append(legsToCheck, legRef{
				t.midBridge.secondBoardHit.feedID,
				t.midBridge.secondBoardHit.tripID,
				t.midBridge.secondBoardHit.line,
				t.dHit.timeMs,
			})
			if rb := t.midBridge.thirdRailBridge; rb != nil {
				legsToCheck = append(legsToCheck, legRef{
					rb.railBoardHit.feedID,
					rb.railBoardHit.tripID,
					rb.railBoardHit.line,
					rb.railAlightMs,
				})
			}
		}

		skipDirect := false
		for _, leg := range legsToCheck {
			tk := leg.feedID + "|" + leg.tripID
			lk := fmt.Sprintf("%s|%d", strings.ToUpper(strings.TrimSpace(leg.line)), int64(math.Round(float64(leg.arrMs)/120_000.0)))
			dw, ok := directTripWalkMap[tk]
			if !ok {
				dw, ok = directTripWalkMap[lk]
			}
			if ok && (dw <= 1200 || dw <= tWalk+240) {
				skipDirect = true
				break
			}
		}
		if skipDirect {
			continue
		}

		tLeaveMs := planOriginLeaveMs(t)
		dominatedByDirect := false
		for _, d := range finalDirectCandidates {
			dWalk := d.walkSecTotal
			if !(dWalk <= 1080 || dWalk <= tWalk+180) {
				continue
			}
			if arriveByMs != nil {
				if d.totalArrMs <= *arriveByMs && planOriginLeaveMs(d) >= tLeaveMs-120_000 {
					dominatedByDirect = true
					break
				}
			} else if d.totalArrMs <= t.totalArrMs+120_000 {
				dominatedByDirect = true
				break
			}
		}
		if !dominatedByDirect {
			filteredTransferPlansRaw = append(filteredTransferPlansRaw, t)
		}
	}

	sort.SliceStable(filteredTransferPlansRaw, func(i, j int) bool {
		a, b := filteredTransferPlansRaw[i], filteredTransferPlansRaw[j]
		if a.transfers != b.transfers {
			return a.transfers < b.transfers
		}
		if arriveByMs != nil {
			la, lb := planOriginLeaveMs(a), planOriginLeaveMs(b)
			if la != lb {
				return la > lb
			}
			return a.walkSecTotal < b.walkSecTotal
		}
		if a.totalArrMs != b.totalArrMs {
			return a.totalArrMs < b.totalArrMs
		}
		if a.walkSecTotal != b.walkSecTotal {
			return a.walkSecTotal < b.walkSecTotal
		}
		return planOriginLeaveMs(a) > planOriginLeaveMs(b)
	})

	var paretoTransferPlans []candidatePlan
	finalTripVariantCount := make(map[string]int)
	for _, cand := range filteredTransferPlansRaw {
		cLeaveMs := planOriginLeaveMs(cand)
		cWalk := cand.walkSecTotal
		dominated := false
		for _, kept := range paretoTransferPlans {
			if kept.transfers > cand.transfers {
				continue
			}
			if kept.coincidenceSummary != nil && kept.coincidenceSummary.Status == "at_risk" && kept.dHit.tripID != cand.dHit.tripID {
				continue
			}
			kLeaveMs := planOriginLeaveMs(kept)
			kWalk := kept.walkSecTotal
			if kept.dHit.feedID == cand.dHit.feedID && kept.dHit.tripID == cand.dHit.tripID {
				if kLeaveMs >= cLeaveMs-60_000 && kWalk <= cWalk+90 {
					dominated = true
					break
				}
				continue
			}
			if kept.totalArrMs <= cand.totalArrMs-4*60_000 && kLeaveMs >= cLeaveMs-60_000 && kWalk <= cWalk+90 {
				dominated = true
				break
			}
		}
		if dominated {
			continue
		}
		ftk := fmt.Sprintf("%s|%s|%d", cand.dHit.feedID, cand.dHit.tripID, int64(math.Round(float64(cand.totalArrMs)/120_000.0)))
		if finalTripVariantCount[ftk] >= 2 {
			continue
		}
		finalTripVariantCount[ftk]++
		paretoTransferPlans = append(paretoTransferPlans, cand)
	}

	allCandidates := append(finalDirectCandidates, paretoTransferPlans...)
	hasReasonableWalk := false
	for _, c := range allCandidates {
		if c.walkSecTotal <= 1350 {
			hasReasonableWalk = true
			break
		}
	}
	var filteredCandidates []candidatePlan
	if hasReasonableWalk {
		for _, c := range allCandidates {
			if c.walkSecTotal <= 1800 {
				filteredCandidates = append(filteredCandidates, c)
			}
		}
	} else {
		filteredCandidates = allCandidates
	}

	sort.SliceStable(filteredCandidates, func(i, j int) bool {
		score := func(c candidatePlan) float64 {
			w := float64(c.walkSecTotal)
			wPen := w * 1_600
			if w > 900 {
				wPen += (w - 900) * 3_500
			}
			durPen := math.Max(0, float64(c.totalArrMs-c.oHit.timeMs)) * 0.12
			tPen := float64(c.transfers) * 600_000
			if arriveByMs != nil {
				return float64(*arriveByMs-c.totalArrMs) + tPen + wPen
			}
			return float64(c.totalArrMs) + tPen + wPen + durPen
		}
		return score(filteredCandidates[i]) < score(filteredCandidates[j])
	})

	maxOpts := opts.MaxOptions
	if maxOpts <= 0 {
		maxOpts = 16
	}
	if len(filteredCandidates) > maxOpts {
		filteredCandidates = filteredCandidates[:maxOpts]
	}

	fromLabel := from.Name
	if fromLabel == "" {
		fromLabel = "Partenza"
	}
	toLabel := to.Name
	if toLabel == "" {
		toLabel = "Destinazione"
	}

	var results []models.TripOption
	for i, c := range filteredCandidates {
		var legs []models.TripLeg
		if firstWalk := makeWalkLeg(from.Lat, from.Lon, fromLabel, c.oHit.stop.Lat, c.oHit.stop.Lon, c.oHit.stop.StopName, c.walkStartAcc); firstWalk != nil {
			startWalkMs := int64(firstWalk.DurationSec) * 1000
			firstWalk.DepartureMs = int64Ptr(c.oHit.timeMs - startWalkMs)
			firstWalk.ArrivalMs = int64Ptr(c.oHit.timeMs)
			legs = append(legs, *firstWalk)
		}

		if c.isDirect {
			legs = append(legs, buildTransitLeg(c.oHit, c.dHit.stop.Lat, c.dHit.stop.Lon, c.dHit.stop.StopName, c.dHit.stop.StopID, c.dHit.timeMs, int64Ptr(c.dHit.scheduledMs), c.dHit.delaySec, c.boardingNote))
		} else if c.midBridge != nil && c.midBridge.thirdRailBridge != nil {
			rb := c.midBridge.thirdRailBridge
			legs = append(legs, buildTransitLeg(c.oHit, c.midBridge.firstAlightLat, c.midBridge.firstAlightLon, c.midBridge.firstAlightName, c.midBridge.firstAlightStopID, c.midBridge.firstAlightMs, int64Ptr(c.midBridge.firstAlightSchedMs), c.midBridge.firstAlightDelay, c.boardingNote))
			if wToRail := makeWalkLeg(c.midBridge.firstAlightLat, c.midBridge.firstAlightLon, c.midBridge.firstAlightName, rb.railBoardHit.stop.Lat, rb.railBoardHit.stop.Lon, rb.railBoardHit.stop.StopName, rb.railEntryAcc); wToRail != nil {
				wToRail.DepartureMs = int64Ptr(c.midBridge.firstAlightMs)
				wToRail.ArrivalMs = int64Ptr(c.midBridge.firstAlightMs + int64(wToRail.DurationSec)*1000)
				legs = append(legs, *wToRail)
			}
			legs = append(legs, buildTransitLeg(rb.railBoardHit, rb.railAlightLat, rb.railAlightLon, rb.railAlightName, rb.railAlightStopID, rb.railAlightMs, int64Ptr(rb.railAlightSchedMs), rb.railAlightDelay, ""))
			if wFromRail := makeWalkLeg(rb.railAlightLat, rb.railAlightLon, rb.railAlightName, c.midBridge.secondBoardHit.stop.Lat, c.midBridge.secondBoardHit.stop.Lon, c.midBridge.secondBoardHit.stop.StopName, rb.railExitAcc); wFromRail != nil {
				wFromRail.DepartureMs = int64Ptr(rb.railAlightMs)
				wFromRail.ArrivalMs = int64Ptr(rb.railAlightMs + int64(wFromRail.DurationSec)*1000)
				legs = append(legs, *wFromRail)
			}
			legs = append(legs, buildTransitLeg(c.midBridge.secondBoardHit, c.dHit.stop.Lat, c.dHit.stop.Lon, c.dHit.stop.StopName, c.dHit.stop.StopID, c.dHit.timeMs, int64Ptr(c.dHit.scheduledMs), c.dHit.delaySec, ""))
		} else if c.midBridge != nil {
			legs = append(legs, buildTransitLeg(c.oHit, c.midBridge.firstAlightLat, c.midBridge.firstAlightLon, c.midBridge.firstAlightName, c.midBridge.firstAlightStopID, c.midBridge.firstAlightMs, int64Ptr(c.midBridge.firstAlightSchedMs), c.midBridge.firstAlightDelay, c.boardingNote))
			if midWalk := makeWalkLeg(c.midBridge.firstAlightLat, c.midBridge.firstAlightLon, c.midBridge.firstAlightName, c.midBridge.secondBoardHit.stop.Lat, c.midBridge.secondBoardHit.stop.Lon, c.midBridge.secondBoardHit.stop.StopName, c.midBridge.transferAcc); midWalk != nil {
				midWalk.DepartureMs = int64Ptr(c.midBridge.firstAlightMs)
				midWalk.ArrivalMs = int64Ptr(c.midBridge.firstAlightMs + int64(midWalk.DurationSec)*1000)
				legs = append(legs, *midWalk)
			}
			legs = append(legs, buildTransitLeg(c.midBridge.secondBoardHit, c.dHit.stop.Lat, c.dHit.stop.Lon, c.dHit.stop.StopName, c.dHit.stop.StopID, c.dHit.timeMs, int64Ptr(c.dHit.scheduledMs), c.dHit.delaySec, ""))
		}

		if lastWalk := makeWalkLeg(c.dHit.stop.Lat, c.dHit.stop.Lon, c.dHit.stop.StopName, to.Lat, to.Lon, toLabel, c.walkEndAcc); lastWalk != nil {
			lastWalk.DepartureMs = int64Ptr(c.dHit.timeMs)
			lastWalk.ArrivalMs = int64Ptr(c.dHit.timeMs + int64(lastWalk.DurationSec)*1000)
			legs = append(legs, *lastWalk)
		}

		depActualMs := c.oHit.timeMs
		if len(legs) > 0 && legs[0].DepartureMs != nil {
			depActualMs = *legs[0].DepartureMs
		}
		arrActualMs := c.dHit.timeMs
		if len(legs) > 0 && legs[len(legs)-1].ArrivalMs != nil {
			arrActualMs = *legs[len(legs)-1].ArrivalMs
		}

		hasCorruptLeg := false
		var transitLegs []models.TripLeg
		totalDistM := 0.0
		walkingDistM := 0.0
		hasRail := false
		hasLive := false
		var lineNames []string
		for _, l := range legs {
			totalDistM += l.DistanceMeters
			if l.Mode == "walk" {
				walkingDistM += l.DistanceMeters
			} else if l.Mode == "transit" {
				transitLegs = append(transitLegs, l)
				if l.DepartureMs != nil && l.ArrivalMs != nil && *l.ArrivalMs <= *l.DepartureMs+25_000 {
					hasCorruptLeg = true
				}
				if l.VehicleType == models.VehicleTrain {
					hasRail = true
				}
				if l.IsLive != nil && *l.IsLive {
					hasLive = true
				}
				label := l.Line
				if label == "" {
					label = string(l.VehicleType)
				}
				if label == "" {
					label = "Mezzo"
				}
				lineNames = append(lineNames, label)
			}
		}
		if hasCorruptLeg || arrActualMs <= depActualMs+30_000 {
			continue
		}

		lineSummary := strings.Join(lineNames, " → ")
		modeSummary := "transit"
		if hasRail && c.transfers > 0 {
			modeSummary = "multimodal"
		} else if hasRail {
			modeSummary = "train"
		}
		title := fmt.Sprintf("%s (%d cambi)", lineSummary, c.transfers)
		if c.isDirect {
			title = fmt.Sprintf("%s (Diretto)", lineSummary)
		} else if c.transfers == 1 {
			title = fmt.Sprintf("%s (1 cambio)", lineSummary)
		}
		railDistKm := totalDistM / 1000.0
		estEur := 2.0
		if hasRail {
			estEur = math.Round(math.Max(2.5, math.Min(89, railDistKm*0.14))*100) / 100
		}
		co2Factor := 42.0
		if hasRail {
			co2Factor = 28.0
		}
		co2Grams := math.Round(railDistKm * co2Factor)
		tags := []string{}
		if c.transfers == 0 {
			tags = append(tags, "direct")
		}
		if hasLive {
			tags = append(tags, "live")
		}
		warning := ""
		if c.coincidenceSummary != nil && (c.coincidenceSummary.Status == "missed" || c.coincidenceSummary.Status == "at_risk" || c.coincidenceSummary.Status == "rescued") {
			warning = c.coincidenceSummary.Headline
		}
		durSec := math.Max(60, math.Round(float64(arrActualMs-depActualMs)/1000.0))

		results = append(results, models.TripOption{
			ID:                    fmt.Sprintf("transit-%d-%s", i, strings.Join(lineNames, "-")),
			ModeSummary:           modeSummary,
			Title:                 title,
			Subtitle:              c.oHit.stop.StopName + " → " + c.dHit.stop.StopName,
			TotalDurationSec:      durSec,
			TotalDistanceMeters:   totalDistM,
			WalkingDistanceMeters: walkingDistM,
			Transfers:             c.transfers,
			DepartureMs:           depActualMs,
			ArrivalMs:             arrActualMs,
			EstimatedCostEur:      float64Ptr(estEur),
			Co2Grams:              float64Ptr(co2Grams),
			HasLiveData:           boolPtr(hasLive),
			Tags:                  tags,
			Legs:                  legs,
			CoincidenceSummary:    c.coincidenceSummary,
			Warning:               warning,
		})
	}

	deduped := make([]models.TripOption, 0, len(results))
	seenSigs := make(map[string]struct{}, len(results))
	for _, opt := range results {
		var legParts []string
		for _, l := range opt.Legs {
			if l.Mode != "transit" {
				continue
			}
			depM := int64(0)
			if l.DepartureMs != nil {
				depM = int64(math.Round(float64(*l.DepartureMs) / 60_000.0))
			}
			arrM := int64(0)
			if l.ArrivalMs != nil {
				arrM = int64(math.Round(float64(*l.ArrivalMs) / 60_000.0))
			}
			name := l.Line
			if name == "" {
				name = string(l.VehicleType)
			}
			legParts = append(legParts, fmt.Sprintf("%s@%d->%d", name, depM, arrM))
		}
		sig := fmt.Sprintf("%s__arr@%d", strings.Join(legParts, "||"), int64(math.Round(float64(opt.ArrivalMs)/60_000.0)))
		if _, dup := seenSigs[sig]; dup {
			continue
		}
		seenSigs[sig] = struct{}{}
		deduped = append(deduped, opt)
	}
	return deduped, nil
}

// GetLineShape returns the static GTFS polyline shape (or snapped live TripUpdates shape) for (feedID, line).
func (s *Service) GetLineShape(ctx context.Context, feedID, line string) ([]models.CoordPair, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cfg := s.getFeed(feedID)
	if cfg == nil {
		return []models.CoordPair{}, nil
	}

	target := strings.ToUpper(strings.TrimSpace(line))
	strippedTarget := target
	if strings.HasSuffix(target, "U") && len(target) > 1 {
		strippedTarget = target[:len(target)-1]
	}

	idx, _ := s.loadStaticIndex(ctx, cfg)
	if idx != nil {
		matchedRouteID := ""
		for rID, rMeta := range idx.Routes {
			sn := strings.ToUpper(strings.TrimSpace(rMeta.ShortName))
			ri := strings.ToUpper(strings.TrimSpace(rID))
			if sn == target || ri == target || sn == strippedTarget || ri == strippedTarget {
				matchedRouteID = rID
				break
			}
		}

		trip, ok := findFallbackTripForRoute(idx, matchedRouteID, target)
		if !ok {
			trip, ok = findFallbackTripForRoute(idx, matchedRouteID, strippedTarget)
		}
		if ok && trip.ShapeID != "" {
			if flat, okSh := idx.Shapes[trip.ShapeID]; okSh {
				shape := unpackFloat32Shape(flat)
				if len(shape) > 0 {
					return shape, nil
				}
			}
		}
	} else if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL) {
		if tCtx, err := s.sqliteStore.GetTripContext(feedID, "", line, target, 0, ""); err == nil && tCtx != nil && len(tCtx.Shape) >= 2 {
			return tCtx.Shape, nil
		}
	}

	tuFeed, _ := s.loadTripUpdates(ctx, cfg)
	if tuFeed != nil && idx != nil {
		for _, entry := range tuFeed.byTripId {
			entryRoute := strings.ToUpper(strings.TrimSpace(entry.routeID))
			matchesLine := entryRoute == target || entryRoute == strippedTarget
			if !matchesLine || len(entry.stopUpdates) < 2 {
				continue
			}
			pts := make([]models.CoordPair, 0, len(entry.stopUpdates))
			for _, stu := range entry.stopUpdates {
				if sm, ok := idx.Stops[stu.stopID]; ok {
					pts = append(pts, models.CoordPair{sm.Lat, sm.Lon})
				}
			}
			if len(pts) >= 2 {
				return s.routeGeometry.SnapStopsToNetwork(ctx, feedID+":line:"+target, cfg.DefaultType, pts, SnapOptions{}), nil
			}
		}
	}
	return []models.CoordPair{}, nil
}

// GetLinesInBounds returns transit lines operating within bbox formatted as []models.LineAreaEntry.
func (s *Service) GetLinesInBounds(ctx context.Context, bbox models.BoundingBox, limit int) ([]models.LineAreaEntry, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	if limit <= 0 {
		limit = 90
	}
	feedIDs := s.discoverFeedsForBBox(bbox)

	var wg sync.WaitGroup
	capLoad := len(feedIDs)
	if capLoad > 8 {
		capLoad = 8
	}
	for _, fid := range feedIDs[:capLoad] {
		cfg := s.getFeed(fid)
		if cfg == nil {
			continue
		}
		wg.Add(1)
		go func(c *config.TransitFeedConfig) {
			defer wg.Done()
			_, _ = s.loadStaticIndex(ctx, c)
		}(cfg)
	}
	wg.Wait()

	type liveInfo struct {
		count int
		lat   float64
		lon   float64
	}
	liveCounts := make(map[string]liveInfo)
	if s.store != nil {
		pad := models.BoundingBox{
			MinLat: bbox.MinLat - 0.15,
			MaxLat: bbox.MaxLat + 0.15,
			MinLon: bbox.MinLon - 0.20,
			MaxLon: bbox.MaxLon + 0.20,
		}
		for _, v := range s.store.QueryBBox(
			pad,
			[]models.VehicleType{models.VehicleTrain, models.VehicleMetro, models.VehicleTram, models.VehicleBus, models.VehicleShip},
			60_000,
			"",
			false,
		) {
			if v.Type == models.VehicleAircraft {
				continue
			}
			src := vehicleFeedSource(v)
			lk := strings.ToUpper(strings.TrimSpace(vehicleLineKey(v)))
			if src == "" || lk == "" {
				continue
			}
			k := src + "|" + lk
			cur := liveCounts[k]
			if cur.count == 0 {
				cur = liveInfo{count: 1, lat: v.Lat, lon: v.Lon}
			} else {
				cur.count++
			}
			liveCounts[k] = cur
		}
	}

	var items []models.LineAreaEntry
	seen := make(map[string]struct{})
	const padLat = 0.08
	const padLon = 0.12

	for _, feedID := range feedIDs {
		cfg := s.getFeed(feedID)
		if cfg == nil {
			continue
		}
		idx, _ := s.staticCache.Get(feedID)
		if idx != nil {
			for routeID, rMeta := range idx.Routes {
				rawLine := strings.TrimSpace(rMeta.ShortName)
				if rawLine == "" {
					rawLine = routeID
				}
				lineLabel, vType := classifyRouteMeta(cfg, rawLine, rMeta.LongName, rMeta.RouteType)
				dedupKey := feedID + "|" + strings.ToUpper(lineLabel)
				if _, dup := seen[dedupKey]; dup {
					continue
				}

				var shapes [][]models.CoordPair
				seenShapes := make(map[string]struct{})
				var center *models.LatLonCenter
				if lInfo, okLive := liveCounts[dedupKey]; okLive {
					center = &models.LatLonCenter{Lat: lInfo.lat, Lon: lInfo.lon}
				}
				for _, tripKey := range []string{routeID + ":0", routeID + ":1", routeID} {
					if trip, okT := idx.RouteFallbackTrips[tripKey]; okT && trip.ShapeID != "" {
						if _, dupSh := seenShapes[trip.ShapeID]; dupSh {
							continue
						}
						if flat, okSh := idx.Shapes[trip.ShapeID]; okSh && len(flat) >= 2 {
							seenShapes[trip.ShapeID] = struct{}{}
							unpacked := unpackFloat32Shape(flat)
							shapes = append(shapes, unpacked)
							if center == nil {
								midIdx := len(unpacked) / 2
								center = &models.LatLonCenter{Lat: unpacked[midIdx][0], Lon: unpacked[midIdx][1]}
							}
						}
					}
				}

				if center != nil && (center.Lat < bbox.MinLat-padLat || center.Lat > bbox.MaxLat+padLat ||
					center.Lon < bbox.MinLon-padLon || center.Lon > bbox.MaxLon+padLon) {
					continue
				}

				if shapes == nil {
					shapes = [][]models.CoordPair{}
				}
				seen[dedupKey] = struct{}{}
				items = append(items, models.LineAreaEntry{
					FeedID:      feedID,
					Line:        lineLabel,
					LongName:    rMeta.LongName,
					VehicleType: vType,
					Operator:    cfg.Operator,
					City:        cfg.City,
					Shapes:      shapes,
					LiveCount:   liveCounts[dedupKey].count,
				})
			}
			continue
		}

		// SQLite fallback when staticCache has not loaded this feed into RAM
		if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL) {
			sqlRoutes, err := s.sqliteStore.SearchRoutes(feedID, "", true, 120)
			if err != nil {
				continue
			}
			for _, r := range sqlRoutes {
				rawLine := strings.TrimSpace(r.Meta.ShortName)
				if rawLine == "" {
					rawLine = r.RouteID
				}
				lineLabel, vType := classifyRouteMeta(cfg, rawLine, r.Meta.LongName, r.Meta.RouteType)
				dedupKey := feedID + "|" + strings.ToUpper(lineLabel)
				if _, dup := seen[dedupKey]; dup {
					continue
				}
				var shapes [][]models.CoordPair
				var center *models.LatLonCenter
				if lInfo, okLive := liveCounts[dedupKey]; okLive {
					center = &models.LatLonCenter{Lat: lInfo.lat, Lon: lInfo.lon}
				}
				if tCtx, tErr := s.sqliteStore.GetTripContext(feedID, "", r.RouteID, strings.ToUpper(lineLabel), 0, ""); tErr == nil && tCtx != nil && len(tCtx.Shape) >= 2 {
					shapes = append(shapes, tCtx.Shape)
					if center == nil {
						mid := tCtx.Shape[len(tCtx.Shape)/2]
						center = &models.LatLonCenter{Lat: mid[0], Lon: mid[1]}
					}
				}
				if center != nil && (center.Lat < bbox.MinLat-padLat || center.Lat > bbox.MaxLat+padLat ||
					center.Lon < bbox.MinLon-padLon || center.Lon > bbox.MaxLon+padLon) {
					continue
				}
				if shapes == nil {
					shapes = [][]models.CoordPair{}
				}
				seen[dedupKey] = struct{}{}
				items = append(items, models.LineAreaEntry{
					FeedID:      feedID,
					Line:        lineLabel,
					LongName:    r.Meta.LongName,
					VehicleType: vType,
					Operator:    cfg.Operator,
					City:        cfg.City,
					Shapes:      shapes,
					LiveCount:   liveCounts[dedupKey].count,
				})
			}
		}
	}

	for k, info := range liveCounts {
		if _, dup := seen[k]; dup {
			continue
		}
		parts := strings.SplitN(k, "|", 2)
		if len(parts) != 2 {
			continue
		}
		feedID, lineLabel := parts[0], parts[1]
		cfg := s.getFeed(feedID)
		if cfg == nil {
			continue
		}
		seen[k] = struct{}{}
		items = append(items, models.LineAreaEntry{
			FeedID:      feedID,
			Line:        lineLabel,
			VehicleType: cfg.DefaultType,
			Operator:    cfg.Operator,
			City:        cfg.City,
			Shapes:      [][]models.CoordPair{},
			LiveCount:   info.count,
		})
	}

	sort.SliceStable(items, func(i, j int) bool {
		if items[i].LiveCount != items[j].LiveCount {
			return items[i].LiveCount > items[j].LiveCount
		}
		return naturalLineLess(items[i].Line, items[j].Line)
	})

	if len(items) > limit {
		items = items[:limit]
	}
	if items == nil {
		items = []models.LineAreaEntry{}
	}
	return items, nil
}

// GetLineTimetable builds a full daily + real-time timetable across both directions for (feedID, line).
func (s *Service) GetLineTimetable(
	ctx context.Context,
	feedID, line string,
	opts LineTimetableOptions,
) (*models.LineTimetableResponse, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	cfg := s.getFeed(feedID)
	if cfg == nil {
		return nil, nil
	}

	now := time.Now().UnixMilli()
	if opts.NowMs != nil && *opts.NowMs > 0 {
		now = *opts.NowMs
	}

	var idx *gtfspkg.CompactGtfsIndex
	var tuFeed *cachedTripUpdatesFeed
	var wg sync.WaitGroup
	wg.Add(2)
	go func() {
		defer wg.Done()
		idx, _ = s.loadStaticIndex(ctx, cfg)
	}()
	go func() {
		defer wg.Done()
		tuFeed, _ = s.loadTripUpdates(ctx, cfg)
	}()
	wg.Wait()

	targetUpper := strings.ToUpper(strings.TrimSpace(line))
	strippedUpper := targetUpper
	if strings.HasSuffix(targetUpper, "U") && len(targetUpper) > 1 {
		strippedUpper = targetUpper[:len(targetUpper)-1]
	}

	matchingRouteIDs := make(map[string]struct{})
	resolvedVehicleType := cfg.DefaultType
	longName := ""

	if idx != nil {
		for rID, rMeta := range idx.Routes {
			rawShort := strings.TrimSpace(rMeta.ShortName)
			if rawShort == "" {
				rawShort = rID
			}
			cleanLabel, vType := classifyRouteMeta(cfg, rawShort, rMeta.LongName, rMeta.RouteType)
			cleanUpper := strings.ToUpper(strings.TrimSpace(cleanLabel))
			rawUpper := strings.ToUpper(strings.TrimSpace(rawShort))
			rIDUpper := strings.ToUpper(strings.TrimSpace(rID))
			if cleanUpper == targetUpper || rawUpper == targetUpper || rIDUpper == targetUpper ||
				cleanUpper == strippedUpper || rIDUpper == strippedUpper {
				matchingRouteIDs[rID] = struct{}{}
				if longName == "" && rMeta.LongName != "" {
					longName = rMeta.LongName
				}
				resolvedVehicleType = vType
			}
		}
	}

	liveVehiclesByTrip := make(map[string]models.VehicleRecord)
	var liveVehiclesForLine []models.VehicleRecord
	if s.store != nil {
		for _, v := range s.store.QueryBBox(
			models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180},
			[]models.VehicleType{models.VehicleTrain, models.VehicleMetro, models.VehicleTram, models.VehicleBus, models.VehicleShip},
			90_000,
			"",
			false,
		) {
			if vehicleFeedSource(v) != feedID {
				continue
			}
			vLine := strings.ToUpper(strings.TrimSpace(vehicleLineKey(v)))
			rawR := ""
			if v.Meta != nil {
				rawR = strings.ToUpper(strings.TrimSpace(v.Meta.RawRouteID))
			}
			_, inMatched := matchingRouteIDs[rawR]
			if vLine == targetUpper || vLine == strippedUpper || (rawR != "" && (inMatched || rawR == targetUpper)) {
				liveVehiclesForLine = append(liveVehiclesForLine, v)
				if v.Meta != nil && v.Meta.TripID != "" {
					liveVehiclesByTrip[v.Meta.TripID] = v
				}
				resolvedVehicleType = v.Type
			}
		}
	}

	filterStopIDs := make(map[string]struct{})
	filterStopName := strings.TrimSpace(opts.StopName)
	if opts.StopID != "" && idx != nil {
		filterStopIDs[opts.StopID] = struct{}{}
		exactStopMeta, hasExact := idx.Stops[opts.StopID]
		if hasExact && filterStopName == "" {
			filterStopName = exactStopMeta.Name
		}
		refName := ""
		refBaseName := ""
		if filterStopName != "" {
			refName = normalizeStopName(filterStopName)
			refBaseName = normalizeBasePlaceName(filterStopName)
		}
		var refLat, refLon float64
		hasCoords := false
		if opts.Lat != nil && opts.Lon != nil {
			refLat, refLon, hasCoords = *opts.Lat, *opts.Lon, true
		} else if hasExact {
			refLat, refLon, hasCoords = exactStopMeta.Lat, exactStopMeta.Lon, true
		}
		if hasCoords {
			baseStopID := canonicalStationBaseID(opts.StopID)
			for candID, sm := range idx.Stops {
				if _, exists := filterStopIDs[candID]; exists {
					continue
				}
				if math.Abs(sm.Lat-refLat) > 0.005 || math.Abs(sm.Lon-refLon) > 0.006 {
					continue
				}
				distM := geo.HaversineMeters(refLat, refLon, sm.Lat, sm.Lon)
				sameName := (refName != "" && normalizeStopName(sm.Name) == refName) ||
					(len(refBaseName) >= 3 && normalizeBasePlaceName(sm.Name) == refBaseName)
				sameBase := canonicalStationBaseID(candID) == baseStopID && distM <= 450
				if sameBase || (sameName && distM <= 450) {
					filterStopIDs[candID] = struct{}{}
				}
			}
		}
	}

	tz := ""
	if idx != nil {
		tz = idx.AgencyTimezone
	}
	dayInfo := gtfspkg.GetZonedDayInfo(tz, now)
	var activeToday map[string]struct{}
	var hasCal bool
	if idx != nil {
		activeToday, hasCal = gtfspkg.GetActiveServiceIDsForDate(idx, dayInfo.Today, dayInfo.WeekdayIdx)
	}

	priorityStopTripIDs := make(map[string]struct{})
	for sid := range filterStopIDs {
		if cached, ok := s.stopScheduleCache.Get(feedID + ":" + sid); ok {
			for tid := range cached.byTrip {
				priorityStopTripIDs[tid] = struct{}{}
			}
		}
	}

	type activeTripCandidate struct {
		tripID      string
		directionID int
		headsign    string
		shapeID     string
		priority    int
	}
	var allCandidates []activeTripCandidate
	if idx != nil && len(matchingRouteIDs) > 0 {
		for tripID, tMeta := range idx.Trips {
			if _, ok := matchingRouteIDs[tMeta.RouteID]; !ok {
				continue
			}
			if hasCal && tMeta.ServiceID != "" {
				if _, okSvc := activeToday[tMeta.ServiceID]; !okSvc {
					continue
				}
			}
			prio := 3
			if _, isP := priorityStopTripIDs[tripID]; isP {
				prio = 0
			} else if _, isLive := liveVehiclesByTrip[tripID]; isLive {
				prio = 1
			} else if tuFeed != nil && tuFeed.byTripId[tripID] != nil {
				prio = 2
			}
			allCandidates = append(allCandidates, activeTripCandidate{
				tripID:      tripID,
				directionID: tMeta.DirectionID,
				headsign:    tMeta.Headsign,
				shapeID:     tMeta.ShapeID,
				priority:    prio,
			})
		}
	}

	sort.SliceStable(allCandidates, func(i, j int) bool {
		return allCandidates[i].priority < allCandidates[j].priority
	})

	buckets := make(map[string][]activeTripCandidate)
	var bucketOrder []string
	for _, cand := range allCandidates {
		kPart := normalizeStopName(cand.headsign)
		if kPart == "" {
			kPart = cand.shapeID
		}
		if kPart == "" {
			kPart = "default"
		}
		key := fmt.Sprintf("%d|%s", cand.directionID, kPart)
		if _, exists := buckets[key]; !exists {
			bucketOrder = append(bucketOrder, key)
		}
		buckets[key] = append(buckets[key], cand)
	}

	batchTripIDs := make(map[string]struct{})
	const maxBatchTrips = 240
	for cursor := 0; len(batchTripIDs) < maxBatchTrips; cursor++ {
		progressed := false
		for _, bk := range bucketOrder {
			list := buckets[bk]
			if cursor < len(list) {
				batchTripIDs[list[cursor].tripID] = struct{}{}
				progressed = true
				if len(batchTripIDs) >= maxBatchTrips {
					break
				}
			}
		}
		if !progressed {
			break
		}
	}

	var batchStopTimes map[string][]staticStopTimeEntry
	if len(batchTripIDs) > 0 {
		batchStopTimes = s.loadBatchTripStopTimes(ctx, cfg, batchTripIDs)
	} else {
		batchStopTimes = map[string][]staticStopTimeEntry{}
	}

	type branchGroup struct {
		directionID int
		headsign    string
		originNorm  string
		destNorm    string
		trips       []activeTripCandidate
	}
	rawBranchMap := make(map[string]*branchGroup)

	for _, cand := range allCandidates {
		if _, ok := batchTripIDs[cand.tripID]; !ok {
			continue
		}
		rows := batchStopTimes[cand.tripID]
		if len(rows) == 0 {
			continue
		}
		if len(filterStopIDs) > 0 {
			matched := false
			for _, r := range rows {
				if _, has := filterStopIDs[r.stopID]; has {
					matched = true
					break
				}
			}
			if !matched {
				continue
			}
		}
		firstStopName := ""
		lastStopName := ""
		if idx != nil {
			firstStopName = idx.Stops[rows[0].stopID].Name
			lastStopName = idx.Stops[rows[len(rows)-1].stopID].Name
		}
		effHeadsign := cand.headsign
		if effHeadsign == "" {
			effHeadsign = lastStopName
		}
		if effHeadsign == "" {
			if cand.directionID == 0 {
				effHeadsign = "Andata"
			} else {
				effHeadsign = "Ritorno"
			}
		}
		originNorm := normalizeStopName(firstStopName)
		destTarget := effHeadsign
		if destTarget == "" {
			destTarget = lastStopName
		}
		destNorm := normalizeStopName(destTarget)
		branchKey := fmt.Sprintf("%d|%s|%s", cand.directionID, originNorm, destNorm)
		bg, ok := rawBranchMap[branchKey]
		if !ok {
			bg = &branchGroup{
				directionID: cand.directionID,
				headsign:    effHeadsign,
				originNorm:  originNorm,
				destNorm:    destNorm,
			}
			rawBranchMap[branchKey] = bg
		}
		bg.trips = append(bg.trips, cand)
	}

	sortedBranches := make([]*branchGroup, 0, len(rawBranchMap))
	for _, bg := range rawBranchMap {
		sortedBranches = append(sortedBranches, bg)
	}
	sort.SliceStable(sortedBranches, func(i, j int) bool {
		if len(sortedBranches[j].trips) != len(sortedBranches[i].trips) {
			return len(sortedBranches[i].trips) > len(sortedBranches[j].trips)
		}
		return sortedBranches[i].directionID < sortedBranches[j].directionID
	})

	var directions []models.LineTimetableDirection
	scheduleSource := "live_only"

	branchLimit := len(sortedBranches)
	if branchLimit > 18 {
		branchLimit = 18
	}
	for _, branch := range sortedBranches[:branchLimit] {
		var templateRows []staticStopTimeEntry
		bestShapeID := ""
		bestHeadsign := branch.headsign

		for _, t := range branch.trips {
			rows := batchStopTimes[t.tripID]
			if len(rows) > len(templateRows) {
				templateRows = rows
				if t.shapeID != "" {
					bestShapeID = t.shapeID
				}
				if t.headsign != "" {
					bestHeadsign = t.headsign
				}
			}
			if bestHeadsign == "" && t.headsign != "" {
				bestHeadsign = t.headsign
			}
			if bestShapeID == "" && t.shapeID != "" {
				bestShapeID = t.shapeID
			}
		}
		if len(templateRows) == 0 {
			continue
		}
		scheduleSource = "gtfs_static_rt"

		firstSec := 0
		if templateRows[0].arrivalSec != nil {
			firstSec = *templateRows[0].arrivalSec
		}
		stops := make([]models.LineTimetableStop, 0, len(templateRows))
		templateStopIdx := make(map[string]int, len(templateRows))

		for _, row := range templateRows {
			if idx == nil {
				continue
			}
			sm, okS := idx.Stops[row.stopID]
			if !okS {
				continue
			}
			templateStopIdx[row.stopID] = len(stops)
			offsetMin := math.Round(float64(len(stops)) * 1.5)
			if row.arrivalSec != nil && firstSec > 0 {
				delta := math.Round(float64(*row.arrivalSec-firstSec) / 60.0)
				if delta < 0 {
					delta = 0
				}
				offsetMin = delta
			}
			stops = append(stops, models.LineTimetableStop{
				StopID:    row.stopID,
				StopCode:  sm.Code,
				StopName:  sm.Name,
				Lat:       sm.Lat,
				Lon:       sm.Lon,
				OffsetMin: offsetMin,
			})
		}
		if len(stops) == 0 {
			continue
		}

		var shape []models.CoordPair
		if bestShapeID != "" && idx != nil {
			if flat, okSh := idx.Shapes[bestShapeID]; okSh && len(flat) >= 4 {
				shape = unpackFloat32Shape(flat)
			}
		}
		if len(shape) < 2 {
			shape = make([]models.CoordPair, len(stops))
			for i, st := range stops {
				shape[i] = models.CoordPair{st.Lat, st.Lon}
			}
		}

		trips := make([]models.LineTimetableTrip, 0, len(branch.trips))
		for _, t := range branch.trips {
			rows := batchStopTimes[t.tripID]
			if len(rows) == 0 || rows[0].arrivalSec == nil {
				continue
			}
			firstDepSec := *rows[0].arrivalSec
			depMs := dayInfo.MidnightEpochMs + int64(firstDepSec)*1000
			lastRow := rows[len(rows)-1]
			var schedArrMsPtr *int64
			if lastRow.arrivalSec != nil {
				v := dayInfo.MidnightEpochMs + int64(*lastRow.arrivalSec)*1000
				schedArrMsPtr = &v
			}

			var tuEntry *cachedTripUpdateEntry
			if tuFeed != nil {
				tuEntry = tuFeed.byTripId[t.tripID]
			}
			liveV, hasLiveV := liveVehiclesByTrip[t.tripID]
			var firstStu *cachedTripUpdateStop
			if tuEntry != nil {
				for ui := range tuEntry.stopUpdates {
					if tuEntry.stopUpdates[ui].stopID == rows[0].stopID {
						firstStu = &tuEntry.stopUpdates[ui]
						break
					}
				}
			}
			var delaySec *int
			if firstStu != nil && firstStu.delaySec != nil {
				delaySec = firstStu.delaySec
			} else if tuEntry != nil {
				delaySec = tuEntry.delaySec
			}
			rtDepMs := depMs
			if firstStu != nil && firstStu.arrivalTimeMs != nil {
				rtDepMs = *firstStu.arrivalTimeMs
			} else if delaySec != nil {
				rtDepMs = depMs + int64(*delaySec)*1000
			}
			var rtArrMsPtr *int64
			if schedArrMsPtr != nil {
				v := *schedArrMsPtr
				if delaySec != nil {
					v += int64(*delaySec) * 1000
				}
				rtArrMsPtr = &v
			}

			stopEpochMs := make([]*int64, len(stops))
			var targetStopSchedMs, targetStopMs *int64
			var targetDelaySec *int

			for _, r := range rows {
				sPos, hasPos := templateStopIdx[r.stopID]
				var stuMatch *cachedTripUpdateStop
				if tuEntry != nil {
					for ui := range tuEntry.stopUpdates {
						if tuEntry.stopUpdates[ui].stopID == r.stopID {
							stuMatch = &tuEntry.stopUpdates[ui]
							break
						}
					}
				}
				var sBaseMsPtr *int64
				if r.arrivalSec != nil {
					v := dayInfo.MidnightEpochMs + int64(*r.arrivalSec)*1000
					sBaseMsPtr = &v
				}
				sDelay := delaySec
				if stuMatch != nil && stuMatch.delaySec != nil {
					sDelay = stuMatch.delaySec
				}
				var sRealMsPtr *int64
				if stuMatch != nil && stuMatch.arrivalTimeMs != nil {
					v := *stuMatch.arrivalTimeMs
					sRealMsPtr = &v
				} else if sBaseMsPtr != nil {
					v := *sBaseMsPtr
					if sDelay != nil {
						v += int64(*sDelay) * 1000
					}
					sRealMsPtr = &v
				}
				if hasPos && sRealMsPtr != nil {
					stopEpochMs[sPos] = sRealMsPtr
				}
				if _, inFilter := filterStopIDs[r.stopID]; inFilter && sRealMsPtr != nil && targetStopMs == nil {
					targetStopSchedMs = sBaseMsPtr
					targetStopMs = sRealMsPtr
					targetDelaySec = sDelay
				}
			}

			isCancelled := tuEntry != nil && tuEntry.isCancelled
			effectivePassedTime := rtDepMs + 10*60_000
			if targetStopMs != nil {
				effectivePassedTime = *targetStopMs
			} else if rtArrMsPtr != nil {
				effectivePassedTime = *rtArrMsPtr
			}

			originName := ""
			if idx != nil {
				originName = idx.Stops[rows[0].stopID].Name
			}
			if originName == "" && len(stops) > 0 {
				originName = stops[0].StopName
			}

			finalDest := t.headsign
			if finalDest == "" && idx != nil {
				finalDest = idx.Stops[lastRow.stopID].Name
			}
			if finalDest == "" {
				finalDest = bestHeadsign
			}
			if finalDest == "" && len(stops) > 0 {
				finalDest = stops[len(stops)-1].StopName
			}
			if finalDest == "" {
				finalDest = line
			}

			liveVID := ""
			if hasLiveV {
				liveVID = liveV.ID
			}
			finalDelay := targetDelaySec
			if finalDelay == nil {
				finalDelay = delaySec
			}
			trips = append(trips, models.LineTimetableTrip{
				TripID:              t.tripID,
				VehicleID:           liveVID,
				OriginName:          originName,
				Headsign:            finalDest,
				DepartureSec:        firstDepSec,
				DepartureMs:         depMs,
				RealTimeDepartureMs: rtDepMs,
				ArrivalMs:           rtArrMsPtr,
				TargetStopMs:        targetStopMs,
				TargetStopSchedMs:   targetStopSchedMs,
				DelaySec:            finalDelay,
				IsLive:              hasLiveV || tuEntry != nil,
				IsCancelled:         boolPtrIfTrue(isCancelled),
				IsPassed:            effectivePassedTime < now-60_000,
				StopEpochMs:         stopEpochMs,
			})
		}

		sort.SliceStable(trips, func(i, j int) bool {
			ti := trips[i].RealTimeDepartureMs
			if trips[i].TargetStopMs != nil {
				ti = *trips[i].TargetStopMs
			}
			tj := trips[j].RealTimeDepartureMs
			if trips[j].TargetStopMs != nil {
				tj = *trips[j].TargetStopMs
			}
			return ti < tj
		})

		displayHeadsign := bestHeadsign
		if displayHeadsign == "" && len(stops) > 0 {
			displayHeadsign = stops[len(stops)-1].StopName
		}
		if displayHeadsign == "" {
			if branch.directionID == 0 {
				displayHeadsign = "Andata"
			} else {
				displayHeadsign = "Ritorno"
			}
		}

		directions = append(directions, models.LineTimetableDirection{
			DirectionID: branch.directionID,
			Headsign:    displayHeadsign,
			Shape:       shape,
			Stops:       stops,
			Trips:       trips,
		})
	}

	s.mu.RLock()
	schedProv := s.scheduledStopProviders[feedID]
	s.mu.RUnlock()

	if len(directions) == 0 && (schedProv != nil || tuFeed != nil || len(liveVehiclesForLine) > 0) {
		var fallbackStops []models.LineTimetableStop
		var fallbackTrips []models.LineTimetableTrip

		if schedProv != nil && idx != nil {
			var candStopIDs []string
			if len(filterStopIDs) > 0 {
				for sid := range filterStopIDs {
					candStopIDs = append(candStopIDs, sid)
				}
			} else if len(idx.MetroStopIDs) > 0 {
				for sid := range idx.MetroStopIDs {
					candStopIDs = append(candStopIDs, sid)
				}
			} else {
				for sid := range idx.Stops {
					candStopIDs = append(candStopIDs, sid)
					if len(candStopIDs) >= 30 {
						break
					}
				}
			}
			sort.Strings(candStopIDs)
			if len(candStopIDs) > 0 {
				firstStopID := candStopIDs[0]
				var iterStopIDs []string
				if len(idx.MetroStopIDs) > 0 {
					for sid := range idx.MetroStopIDs {
						iterStopIDs = append(iterStopIDs, sid)
					}
				} else {
					for sid := range idx.Stops {
						iterStopIDs = append(iterStopIDs, sid)
					}
				}
				sort.Strings(iterStopIDs)
				if len(iterStopIDs) > 28 {
					iterStopIDs = iterStopIDs[:28]
				}
				for _, sid := range iterStopIDs {
					if sm, okS := idx.Stops[sid]; okS {
						fallbackStops = append(fallbackStops, models.LineTimetableStop{
							StopID:    sid,
							StopCode:  sm.Code,
							StopName:  sm.Name,
							Lat:       sm.Lat,
							Lon:       sm.Lon,
							OffsetMin: float64(len(fallbackStops) * 2),
						})
					}
				}

				rows := schedProv(firstStopID, feedID, now)
				for _, a := range rows {
					if strings.ToUpper(strings.TrimSpace(a.Line)) != targetUpper {
						continue
					}
					tMs := now
					if a.RealTimeMs != nil {
						tMs = *a.RealTimeMs
					} else if a.ScheduledTimeMs != nil {
						tMs = *a.ScheduledTimeMs
					}
					depMs := tMs
					if a.ScheduledTimeMs != nil {
						depMs = *a.ScheduledTimeMs
					}
					tid := a.TripID
					if tid == "" {
						tid = fmt.Sprintf("%s:%s:%d", feedID, targetUpper, tMs)
					}
					headsign := a.Destination
					if headsign == "" {
						headsign = line
					}
					epochs := make([]*int64, len(fallbackStops))
					for idxS := range fallbackStops {
						v := tMs + int64(idxS)*120_000
						epochs[idxS] = &v
					}
					var tStopMs, tSchedMs *int64
					if len(filterStopIDs) > 0 {
						tStopMs = int64Ptr(tMs)
						tSchedMs = int64Ptr(depMs)
					}
					fallbackTrips = append(fallbackTrips, models.LineTimetableTrip{
						TripID:              tid,
						VehicleID:           a.VehicleID,
						OriginName:          idx.Stops[firstStopID].Name,
						Headsign:            headsign,
						DepartureSec:        int(math.Round(float64(tMs-dayInfo.MidnightEpochMs) / 1000.0)),
						DepartureMs:         depMs,
						RealTimeDepartureMs: tMs,
						TargetStopMs:        tStopMs,
						TargetStopSchedMs:   tSchedMs,
						DelaySec:            a.DelaySec,
						IsLive:              a.IsLive != nil && *a.IsLive,
						IsCancelled:         a.IsCancelled,
						IsPassed:            a.IsPassed != nil && *a.IsPassed,
						PlatformLabel:       a.PlatformLabel,
						StopEpochMs:         epochs,
					})
					if len(fallbackTrips) >= 40 {
						break
					}
				}
				if len(fallbackTrips) > 0 {
					scheduleSource = "scheduled_overlay"
				}
			}
		}

		if len(fallbackTrips) > 0 || len(liveVehiclesForLine) > 0 {
			if len(fallbackTrips) == 0 {
				for _, v := range liveVehiclesForLine {
					tid := v.ID
					origin := ""
					dest := v.Callsign
					if v.Meta != nil {
						if v.Meta.TripID != "" {
							tid = v.Meta.TripID
						}
						origin = v.Meta.Origin
						if v.Meta.Destination != "" {
							dest = v.Meta.Destination
						}
					}
					if dest == "" {
						dest = line
					}
					fallbackTrips = append(fallbackTrips, models.LineTimetableTrip{
						TripID:              tid,
						VehicleID:           v.ID,
						OriginName:          origin,
						Headsign:            dest,
						DepartureSec:        int(math.Round(float64(v.UpdatedAt-dayInfo.MidnightEpochMs) / 1000.0)),
						DepartureMs:         v.UpdatedAt,
						RealTimeDepartureMs: v.UpdatedAt,
						IsLive:              true,
						IsPassed:            false,
						StopEpochMs:         []*int64{},
					})
				}
			}
			sort.SliceStable(fallbackTrips, func(i, j int) bool {
				return fallbackTrips[i].RealTimeDepartureMs < fallbackTrips[j].RealTimeDepartureMs
			})
			lineShape, _ := s.GetLineShape(ctx, feedID, line)
			headsign := line
			if len(fallbackTrips) > 0 && fallbackTrips[0].Headsign != "" {
				headsign = fallbackTrips[0].Headsign
			}
			if fallbackStops == nil {
				fallbackStops = []models.LineTimetableStop{}
			}
			directions = append(directions, models.LineTimetableDirection{
				DirectionID: 0,
				Headsign:    headsign,
				Shape:       lineShape,
				Stops:       fallbackStops,
				Trips:       fallbackTrips,
			})
		}
	}

	if len(directions) == 0 {
		return nil, nil
	}

	return &models.LineTimetableResponse{
		FeedID:            feedID,
		Line:              line,
		LongName:          longName,
		Operator:          cfg.Operator,
		City:              cfg.City,
		VehicleType:       resolvedVehicleType,
		LiveVehiclesCount: len(liveVehiclesForLine),
		ScheduleSource:    scheduleSource,
		FilterStopName:    filterStopName,
		Directions:        directions,
	}, nil
}

// GetStopArrivals returns live + scheduled arrivals/departures, sibling platforms, and radiating line shapes for stopID.
func (s *Service) GetStopArrivals(
	ctx context.Context,
	stopID string,
	opts StopArrivalsOptions,
) (*models.StopArrivalsResponse, error) {
	if ctx == nil {
		ctx = context.Background()
	}
	incSib := 0
	if opts.IncludeSiblings != nil && *opts.IncludeSiblings {
		incSib = 1
	}
	cacheKey := fmt.Sprintf("%s|%s|%d", stopID, opts.FeedID, incSib)
	now := time.Now().UnixMilli()
	if cached, ok := s.stopArrivalsResponseCache.Get(cacheKey); ok && cached.expiresAt > now {
		cp := cached.data
		return &cp, nil
	}

	res := s.computeStopArrivals(ctx, stopID, opts)
	s.stopArrivalsResponseCache.Set(cacheKey, cachedStopArrivals{
		data:      res,
		expiresAt: time.Now().UnixMilli() + stopArrivalsCacheTTL.Milliseconds(),
	})
	return &res, nil
}

func (s *Service) computeStopArrivals(
	ctx context.Context,
	stopID string,
	opts StopArrivalsOptions,
) models.StopArrivalsResponse {
	now := time.Now().UnixMilli()
	var candidateVehicles []models.VehicleRecord
	if opts.Lat != nil && opts.Lon != nil && s.store != nil {
		candidateVehicles = s.store.QueryBBox(
			models.BoundingBox{
				MinLat: *opts.Lat - 0.95,
				MaxLat: *opts.Lat + 0.95,
				MinLon: *opts.Lon - 1.25,
				MaxLon: *opts.Lon + 1.25,
			},
			[]models.VehicleType{models.VehicleBus, models.VehicleTram, models.VehicleMetro, models.VehicleTrain, models.VehicleShip},
			3000,
			"",
			false,
		)
	}

	feedSet := make(map[string]struct{})
	requestedFeedID := ""
	if opts.FeedID != "" {
		requestedFeedID = s.resolveOverlayFeedID(opts.FeedID)
	}
	requestedFeedCfg := s.getFeed(requestedFeedID)
	hasKnownRequestedFeed := requestedFeedID != "" && requestedFeedCfg != nil
	if hasKnownRequestedFeed {
		feedSet[requestedFeedID] = struct{}{}
	}

	isTrainOnlyQuery := (requestedFeedCfg != nil && requestedFeedCfg.DefaultType == models.VehicleTrain) ||
		reStationSuffix.MatchString(stopID)

	needsDiscovery := !hasKnownRequestedFeed || isTrainOnlyQuery || (opts.IncludeSiblings != nil && *opts.IncludeSiblings)
	if needsDiscovery && opts.Lat != nil && opts.Lon != nil {
		for _, fid := range s.discoverFeedsForBBox(models.BoundingBox{
			MinLat: *opts.Lat - 0.02,
			MaxLat: *opts.Lat + 0.02,
			MinLon: *opts.Lon - 0.02,
			MaxLon: *opts.Lon + 0.02,
		}) {
			feedSet[fid] = struct{}{}
		}
		for _, v := range candidateVehicles {
			if math.Abs(v.Lat-*opts.Lat) > 0.025 || math.Abs(v.Lon-*opts.Lon) > 0.025 {
				continue
			}
			src := vehicleFeedSource(v)
			if s.getFeed(src) != nil {
				feedSet[src] = struct{}{}
			}
		}
	}

	vehiclesByTrip := make(map[string]models.VehicleRecord, len(candidateVehicles))
	for _, v := range candidateVehicles {
		if v.Meta != nil && v.Meta.TripID != "" {
			vehiclesByTrip[v.Meta.TripID] = v
		}
	}

	resolvedName := strings.TrimSpace(opts.Name)
	resolvedCode := ""
	resolvedDesc := ""
	resolvedFeedID := requestedFeedID
	resolvedLat := opts.Lat
	resolvedLon := opts.Lon
	resolvedParentStation := ""
	baseStopID := canonicalStationBaseID(stopID)

	var activeFeedIDs []string
	for fid := range feedSet {
		cfg := s.getFeed(fid)
		if cfg == nil {
			continue
		}
		if isTrainOnlyQuery && cfg.DefaultType != models.VehicleTrain {
			continue
		}
		activeFeedIDs = append(activeFeedIDs, fid)
	}
	sort.Strings(activeFeedIDs)

	type loadedFeedEntry struct {
		feedID    string
		cfg       *config.TransitFeedConfig
		staticIdx *gtfspkg.CompactGtfsIndex
		hasSQLite bool
		tuFeed    *cachedTripUpdatesFeed
	}

	loadedFeeds := make([]loadedFeedEntry, len(activeFeedIDs))
	var loadWg sync.WaitGroup
	for i, fid := range activeFeedIDs {
		loadWg.Add(1)
		go func(idxPos int, feedID string) {
			defer loadWg.Done()
			cfg := s.getFeed(feedID)
			if cfg == nil {
				return
			}
			var staticIdx *gtfspkg.CompactGtfsIndex
			hasSQLite := s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedID, cfg.StaticGTFSURL)

			var subWg sync.WaitGroup
			subWg.Add(2)
			go func() {
				defer subWg.Done()
				if cached, ok := s.staticCache.Get(feedID); ok && cached != nil {
					staticIdx = cached
					return
				}
				if hasSQLite {
					return
				}
				staticIdx, _ = s.loadStaticIndexWithTimeout(ctx, cfg, 2000*time.Millisecond)
			}()
			var tuFeed *cachedTripUpdatesFeed
			go func() {
				defer subWg.Done()
				tuFeed = s.loadTripUpdatesWithTimeout(ctx, cfg, 1200*time.Millisecond)
			}()
			subWg.Wait()

			loadedFeeds[idxPos] = loadedFeedEntry{
				feedID:    feedID,
				cfg:       cfg,
				staticIdx: staticIdx,
				hasSQLite: hasSQLite,
				tuFeed:    tuFeed,
			}
		}(i, fid)
	}
	loadWg.Wait()

	// Helper to lookup stop metadata from either staticIdx or SQLite
	lookupStop := func(lf loadedFeedEntry, sid string) (gtfspkg.GtfsStopMeta, bool) {
		if lf.staticIdx != nil {
			sm, ok := lf.staticIdx.Stops[sid]
			return sm, ok
		}
		if lf.hasSQLite {
			if row, err := s.sqliteStore.GetStop(lf.feedID, sid); err == nil && row != nil {
				return row.Meta, true
			}
		}
		return gtfspkg.GtfsStopMeta{}, false
	}

	for _, lf := range loadedFeeds {
		if lf.cfg == nil {
			continue
		}
		staticStop, ok := lookupStop(lf, stopID)
		if !ok && baseStopID != stopID {
			staticStop, ok = lookupStop(lf, baseStopID)
		}
		if ok {
			if resolvedName == "" {
				resolvedName = staticStop.Name
			}
			if resolvedCode == "" {
				resolvedCode = staticStop.Code
			}
			if resolvedDesc == "" {
				resolvedDesc = staticStop.Desc
			}
			if resolvedFeedID == "" {
				resolvedFeedID = lf.feedID
			}
			if resolvedLat == nil {
				v := staticStop.Lat
				resolvedLat = &v
			}
			if resolvedLon == nil {
				v := staticStop.Lon
				resolvedLon = &v
			}
			if resolvedParentStation == "" && staticStop.ParentStation != "" {
				resolvedParentStation = staticStop.ParentStation
			}
		}
	}

	if len(candidateVehicles) == 0 && resolvedLat != nil && resolvedLon != nil && s.store != nil {
		fallbackVehicles := s.store.QueryBBox(
			models.BoundingBox{
				MinLat: *resolvedLat - 0.95,
				MaxLat: *resolvedLat + 0.95,
				MinLon: *resolvedLon - 1.25,
				MaxLon: *resolvedLon + 1.25,
			},
			[]models.VehicleType{models.VehicleBus, models.VehicleTram, models.VehicleMetro, models.VehicleTrain, models.VehicleShip},
			3000,
			"",
			false,
		)
		for _, v := range fallbackVehicles {
			candidateVehicles = append(candidateVehicles, v)
			if v.Meta != nil && v.Meta.TripID != "" {
				vehiclesByTrip[v.Meta.TripID] = v
			}
		}
	}

	loadedFeedIDSet := make(map[string]struct{}, len(loadedFeeds))
	loadedByFeedID := make(map[string]loadedFeedEntry, len(loadedFeeds))
	for _, lf := range loadedFeeds {
		if lf.cfg != nil {
			loadedFeedIDSet[lf.feedID] = struct{}{}
			loadedByFeedID[lf.feedID] = lf
		}
	}
	schedProviderCoveredStops := make(map[string]struct{})

	type poleCollection struct {
		arrivals       []models.StopArrivalInfo
		directionLabel string
		headsigns      []string
		lines          []string
	}

	getTripAndRouteMeta := func(lf loadedFeedEntry, tripID, rawRouteID string) (*gtfspkg.GtfsTripMeta, *gtfspkg.GtfsRouteMeta) {
		var tMeta *gtfspkg.GtfsTripMeta
		var rMeta *gtfspkg.GtfsRouteMeta
		if lf.staticIdx != nil {
			if tripID != "" {
				if tm, ok := lf.staticIdx.Trips[tripID]; ok {
					tMeta = &tm
					if rawRouteID == "" {
						rawRouteID = tm.RouteID
					}
				}
			}
			if rawRouteID != "" {
				if rm, ok := lf.staticIdx.Routes[rawRouteID]; ok {
					rMeta = &rm
				}
			}
			return tMeta, rMeta
		}
		if lf.hasSQLite && (tripID != "" || rawRouteID != "") {
			if tCtx, err := s.sqliteStore.GetTripContext(lf.feedID, tripID, rawRouteID, strings.ToUpper(rawRouteID), 0, ""); err == nil && tCtx != nil {
				tMeta = tCtx.TripMeta
				rMeta = tCtx.RouteMeta
			}
		}
		return tMeta, rMeta
	}

	getFeedTimezone := func(lf loadedFeedEntry) string {
		if lf.staticIdx != nil {
			return lf.staticIdx.AgencyTimezone
		}
		if lf.hasSQLite {
			if meta, err := s.sqliteStore.GetMeta(lf.feedID); err == nil && meta != nil {
				return meta.AgencyTimezone
			}
		}
		return ""
	}

	collectForPole := func(targetStopID, targetStopCode string) poleCollection {
		var poleArrivals []models.StopArrivalInfo
		seenKeys := make(map[string]struct{})
		var bearings []float64
		headsignSet := make(map[string]struct{})
		var headsigns []string
		lineSet := make(map[string]struct{})
		var lines []string

		addLine := func(l string) {
			if l == "" {
				return
			}
			if _, ok := lineSet[l]; !ok {
				lineSet[l] = struct{}{}
				lines = append(lines, l)
			}
		}
		addHeadsign := func(h string) {
			if h == "" {
				return
			}
			if _, ok := headsignSet[h]; !ok {
				headsignSet[h] = struct{}{}
				if len(headsigns) < 3 {
					headsigns = append(headsigns, h)
				}
			}
		}

		todayMidnightApprox := localMidnightEpochMs(now)

		for _, lf := range loadedFeeds {
			if lf.cfg == nil {
				continue
			}
			originStop, hasOriginStop := lookupStop(lf, targetStopID)
			var stopMatches []tripUpdateStopMatch
			if lf.tuFeed != nil {
				stopMatches = lf.tuFeed.byStopId[targetStopID]
			}

			for _, m := range stopMatches {
				entry := m.entry
				match := entry.stopUpdates[m.stopIdx]
				if match.isSkipped {
					continue
				}
				tripID := entry.tripID
				liveVehicle, hasLiveV := vehiclesByTrip[tripID]
				if tripID == "" {
					hasLiveV = false
				}
				dedupeKey := ""
				if hasLiveV {
					dedupeKey = liveVehicle.ID
				} else if tripID != "" {
					dedupeKey = lf.feedID + ":" + tripID
				} else {
					dedupeKey = fmt.Sprintf("%s:%d", lf.feedID, len(poleArrivals))
				}
				if _, dup := seenKeys[dedupeKey]; dup {
					continue
				}
				seenKeys[dedupeKey] = struct{}{}

				liveRawRID := ""
				liveRouteID := ""
				liveCallsign := ""
				liveOp := ""
				liveSrc := ""
				var liveStopSeq *int
				if hasLiveV {
					liveCallsign = liveVehicle.Callsign
					if liveVehicle.Meta != nil {
						liveRawRID = liveVehicle.Meta.RawRouteID
						liveRouteID = liveVehicle.Meta.RouteID
						liveOp = liveVehicle.Meta.Operator
						liveSrc = liveVehicle.Meta.Source
						liveStopSeq = liveVehicle.Meta.StopSequence
					}
				}

				rawRID := firstNonEmptyStr(entry.routeID, liveRawRID)
				tripMeta, routeMeta := getTripAndRouteMeta(lf, tripID, rawRID)
				if rawRID == "" && tripMeta != nil {
					rawRID = tripMeta.RouteID
				}
				shortName := ""
				longName := ""
				var routeType *int
				if routeMeta != nil {
					shortName = routeMeta.ShortName
					longName = routeMeta.LongName
					routeType = routeMeta.RouteType
				}

				classifiedLine, classifiedType := classifyRouteMeta(lf.cfg, firstNonEmptyStr(shortName, rawRID), longName, routeType)
				originName := ""
				if hasOriginStop {
					originName = originStop.Name
				}
				resolvedStopType := s.resolveStopVehicleType(lf.feedID, targetStopID, originName, lf.cfg, lf.staticIdx)
				vType := classifiedType
				if hasLiveV {
					vType = liveVehicle.Type
				} else if vType == "" {
					vType = resolvedStopType
				}

				line := firstNonEmptyStr(classifiedLine, shortName, liveRouteID, rawRID, liveCallsign, "?")
				if lf.feedID == "fr-sncf" && strings.HasPrefix(targetStopID, "StopPoint:OCE") {
					switch {
					case reSNCFOuigo.MatchString(targetStopID):
						line = "OUIGO"
					case reSNCFTgv.MatchString(targetStopID):
						line = "TGV"
					case reSNCFLyria.MatchString(targetStopID):
						line = "Lyria"
					case reSNCFIce.MatchString(targetStopID):
						line = "ICE"
					case reSNCFIcn.MatchString(targetStopID):
						line = "ICN"
					case reSNCFIc.MatchString(targetStopID):
						line = "IC"
					case reSNCFTrain.MatchString(targetStopID) && (line == "" || line == "?" || len(line) > 5):
						line = "TER"
					}
				} else if lf.feedID == "fr-trenitalia" && reOnly3to5Digits.MatchString(rawRID) {
					line = "FR " + rawRID
				}
				addLine(line)

				if hasOriginStop && m.stopIdx+1 < len(entry.stopUpdates) {
					if nextStopMeta, okN := lookupStop(lf, entry.stopUpdates[m.stopIdx+1].stopID); okN {
						d := geo.HaversineMeters(originStop.Lat, originStop.Lon, nextStopMeta.Lat, nextStopMeta.Lon)
						if d > 15 {
							bearings = append(bearings, geo.ComputeBearingDegrees(originStop.Lat, originStop.Lon, nextStopMeta.Lat, nextStopMeta.Lon))
						}
					}
				}

				dest := ""
				if tripMeta != nil {
					dest = strings.TrimSpace(tripMeta.Headsign)
				}
				if (dest == "" || reOnly3to6Digits.MatchString(dest)) && len(entry.stopUpdates) > 0 {
					lastID := entry.stopUpdates[len(entry.stopUpdates)-1].stopID
					if smLast, okL := lookupStop(lf, lastID); okL && smLast.Name != "" {
						dest = smLast.Name
					}
				}
				if dest == "" && longName != "" {
					dest = longName
				}
				addHeadsign(dest)

				realTimeMs := match.arrivalTimeMs
				effectiveDelay := match.delaySec
				if effectiveDelay == nil {
					effectiveDelay = entry.delaySec
				}
				offsetMs := int64(0)
				if effectiveDelay != nil {
					offsetMs = int64(*effectiveDelay) * 1000
				}
				var scheduledTimeMs *int64
				if realTimeMs != nil {
					v := *realTimeMs - offsetMs
					scheduledTimeMs = &v
				}
				effArrMs := firstNonNilInt64(realTimeMs, scheduledTimeMs)
				if effArrMs != nil && *effArrMs < todayMidnightApprox-4*3600_000 {
					continue
				}

				isAncient := effArrMs != nil && *effArrMs < now-15*60_000
				enRouteBeforeStop := !isAncient && hasLiveV && liveStopSeq != nil && match.sequence != nil && *liveStopSeq <= *match.sequence

				isLastTuStop := len(entry.stopUpdates) >= 2 && m.stopIdx == len(entry.stopUpdates)-1
				var arrOrigin string
				if isLastTuStop && entry.stopUpdates[0].stopID != "" {
					if smOrig, okO := lookupStop(lf, entry.stopUpdates[0].stopID); okO {
						arrOrigin = smOrig.Name
					}
				}
				movement := ""
				if len(entry.stopUpdates) >= 2 {
					if isLastTuStop {
						movement = "arrival"
					} else {
						movement = "departure"
					}
				}
				isPassed := false
				if !enRouteBeforeStop && effArrMs != nil {
					isPassed = *effArrMs < now-90_000
				}
				isLive := hasLiveV || realTimeMs != nil || effectiveDelay != nil
				rtDisplay := realTimeMs
				if rtDisplay == nil {
					rtDisplay = scheduledTimeMs
				}
				liveVID := ""
				if hasLiveV {
					liveVID = liveVehicle.ID
				}

				poleArrivals = append(poleArrivals, models.StopArrivalInfo{
					TripID:          tripID,
					VehicleID:       liveVID,
					VehicleType:     vType,
					Line:            line,
					Operator:        firstNonEmptyStr(liveOp, lf.cfg.Operator),
					Source:          firstNonEmptyStr(liveSrc, lf.feedID),
					Destination:     dest,
					Origin:          arrOrigin,
					Movement:        movement,
					StopID:          targetStopID,
					StopCode:        targetStopCode,
					ScheduledTimeMs: scheduledTimeMs,
					RealTimeMs:      rtDisplay,
					DelaySec:        effectiveDelay,
					IsCancelled:     boolPtrIfTrue(entry.isCancelled),
					IsLive:          boolPtr(isLive),
					IsPassed:        boolPtr(isPassed),
				})
			}

			for _, v := range candidateVehicles {
				if v.Meta == nil || v.Meta.StopID != targetStopID {
					continue
				}
				vSrc := vehicleFeedSource(v)
				_, loadedVSrc := loadedFeedIDSet[vSrc]
				if vSrc != lf.feedID && loadedVSrc {
					continue
				}
				if _, dup := seenKeys[v.ID]; dup {
					continue
				}
				seenKeys[v.ID] = struct{}{}

				tripMeta, routeMeta := getTripAndRouteMeta(lf, v.Meta.TripID, v.Meta.RawRouteID)
				sn := ""
				ln := ""
				if routeMeta != nil {
					sn = routeMeta.ShortName
					ln = routeMeta.LongName
				}
				line := firstNonEmptyStr(v.Meta.RouteID, sn, v.Callsign)
				addLine(line)
				dest := ""
				if tripMeta != nil {
					dest = strings.TrimSpace(tripMeta.Headsign)
				}
				if dest == "" {
					dest = ln
				}
				addHeadsign(dest)
				if v.Speed > 0.5 {
					bearings = append(bearings, v.Heading)
				}
				poleArrivals = append(poleArrivals, models.StopArrivalInfo{
					TripID:      v.Meta.TripID,
					VehicleID:   v.ID,
					VehicleType: v.Type,
					Line:        line,
					Operator:    firstNonEmptyStr(v.Meta.Operator, lf.cfg.Operator),
					Source:      firstNonEmptyStr(v.Meta.Source, lf.feedID),
					Destination: dest,
					StopID:      targetStopID,
					StopCode:    targetStopCode,
					IsLive:      boolPtr(true),
					IsPassed:    boolPtr(false),
				})
			}

			s.mu.RLock()
			schedProv := s.scheduledStopProviders[lf.feedID]
			s.mu.RUnlock()
			if schedProv != nil {
				scheduled := schedProv(targetStopID, lf.feedID, now)
				if len(scheduled) > 0 {
					schedProviderCoveredStops[lf.feedID+":"+targetStopID] = struct{}{}
				}
				upcomingCount := 0
				for _, sa := range scheduled {
					if sa.IsPassed == nil || !*sa.IsPassed {
						upcomingCount++
					}
					var key string
					if sa.TripID != "" {
						key = "trip:" + sa.TripID
					} else if sa.ScheduledTimeMs != nil {
						key = fmt.Sprintf("%s:%d", sa.Line, *sa.ScheduledTimeMs)
					} else {
						key = fmt.Sprintf("%s:%d", sa.Line, len(poleArrivals))
					}
					if _, dup := seenKeys[key]; dup {
						continue
					}
					seenKeys[key] = struct{}{}
					addLine(sa.Line)
					addHeadsign(sa.Destination)
					poleArrivals = append(poleArrivals, sa)
				}

				tzDayInfo := gtfspkg.GetZonedDayInfo(getFeedTimezone(lf), now)
				localElapsedMs := now - tzDayInfo.MidnightEpochMs
				if (localElapsedMs >= 20*3600_000 && upcomingCount < 10) ||
					(localElapsedMs >= 16*3600_000 && upcomingCount == 0) {
					tomorrowAnchorMs := tzDayInfo.TomorrowMidnightEpochMs + 6*3600_000
					tomorrowScheduled := schedProv(targetStopID, lf.feedID, tomorrowAnchorMs)
					minFloor := now
					if tzDayInfo.TomorrowMidnightEpochMs > minFloor {
						minFloor = tzDayInfo.TomorrowMidnightEpochMs
					}
					addedTom := 0
					for _, sa := range tomorrowScheduled {
						msPtr := firstNonNilInt64(sa.ScheduledTimeMs, sa.RealTimeMs)
						if msPtr == nil || *msPtr <= minFloor {
							continue
						}
						ms := *msPtr
						key := fmt.Sprintf("%s:%d:next", sa.Line, ms)
						if sa.TripID != "" {
							key = fmt.Sprintf("trip:%s:next:%d", sa.TripID, ms)
						}
						if _, dup := seenKeys[key]; dup {
							continue
						}
						seenKeys[key] = struct{}{}
						addLine(sa.Line)
						addHeadsign(sa.Destination)
						saCopy := sa
						saCopy.IsPassed = boolPtr(false)
						saCopy.IsLive = boolPtr(false)
						poleArrivals = append(poleArrivals, saCopy)
						addedTom++
						if addedTom >= 60 {
							break
						}
					}
				}
			}
		}

		dirLabel := ""
		if len(bearings) > 0 {
			sumSin, sumCos := 0.0, 0.0
			for _, b := range bearings {
				sumSin += math.Sin(b * degToRad)
				sumCos += math.Cos(b * degToRad)
			}
			avgDeg := math.Atan2(sumSin, sumCos) * radToDeg
			dirLabel = BearingToItalianLabel(avgDeg)
		}

		return poleCollection{
			arrivals:       poleArrivals,
			directionLabel: dirLabel,
			headsigns:      headsigns,
			lines:          lines,
		}
	}

	primaryData := collectForPole(stopID, resolvedCode)
	var primaryAliasIDs []string
	if baseStopID != "" && baseStopID != stopID {
		primaryAliasIDs = append(primaryAliasIDs, baseStopID)
	}
	if resolvedParentStation != "" && resolvedParentStation != stopID && resolvedParentStation != baseStopID {
		primaryAliasIDs = append(primaryAliasIDs, resolvedParentStation)
	}

	arrivalSigKey := func(a models.StopArrivalInfo) string {
		idPart := a.VehicleID
		if idPart == "" {
			idPart = a.TripID
		}
		tStr := ""
		if a.ScheduledTimeMs != nil {
			tStr = strconv.FormatInt(*a.ScheduledTimeMs, 10)
		} else if a.RealTimeMs != nil {
			tStr = strconv.FormatInt(*a.RealTimeMs, 10)
		}
		return idPart + "|" + a.Line + "|" + tStr
	}

	primarySeenKeys := make(map[string]struct{}, len(primaryData.arrivals))
	for _, a := range primaryData.arrivals {
		primarySeenKeys[arrivalSigKey(a)] = struct{}{}
	}
	for _, aliasID := range primaryAliasIDs {
		aliasData := collectForPole(aliasID, resolvedCode)
		for _, l := range aliasData.lines {
			if !containsString(primaryData.lines, l) {
				primaryData.lines = append(primaryData.lines, l)
			}
		}
		for _, h := range aliasData.headsigns {
			if !containsString(primaryData.headsigns, h) {
				primaryData.headsigns = append(primaryData.headsigns, h)
			}
		}
		if primaryData.directionLabel == "" && aliasData.directionLabel != "" {
			primaryData.directionLabel = aliasData.directionLabel
		}
		for _, a := range aliasData.arrivals {
			k := arrivalSigKey(a)
			if _, dup := primarySeenKeys[k]; !dup {
				primarySeenKeys[k] = struct{}{}
				primaryData.arrivals = append(primaryData.arrivals, a)
			}
		}
	}

	primaryFeedCfg := s.getFeed(resolvedFeedID)
	primaryLF := loadedByFeedID[resolvedFeedID]
	var primaryStopType models.VehicleType
	if primaryFeedCfg != nil && resolvedFeedID != "" {
		primaryStopType = s.resolveStopVehicleType(resolvedFeedID, stopID, resolvedName, primaryFeedCfg, primaryLF.staticIdx)
	}
	isMetroStop := primaryStopType == models.VehicleMetro
	isTrainStation := primaryStopType == models.VehicleTrain ||
		(primaryFeedCfg != nil && primaryFeedCfg.DefaultType == models.VehicleTrain) ||
		reStationSuffix.MatchString(stopID) ||
		resolvedFeedID == "italia-trenitalia" ||
		resolvedFeedID == "italia-italo" ||
		resolvedFeedID == "fr-sncf" ||
		resolvedFeedID == "fr-trenitalia" ||
		resolvedFeedID == "de-db-fv" ||
		resolvedFeedID == "es-renfe" ||
		resolvedFeedID == "be-sncb" ||
		resolvedFeedID == "eu-eurostar" ||
		reTrainFeedHint.MatchString(resolvedFeedID) ||
		reTrainStationName.MatchString(strings.TrimSpace(resolvedName))

	var siblingStops []models.SiblingStopInfo
	seenSiblingKeys := make(map[string]struct{})
	seenSiblingKeys[resolvedFeedID+":"+stopID] = struct{}{}
	for _, aid := range primaryAliasIDs {
		seenSiblingKeys[resolvedFeedID+":"+aid] = struct{}{}
	}

	if resolvedLat != nil && resolvedLon != nil {
		normPrimary := normalizeStopName(resolvedName)
		normMetroPrimary := normPrimary
		if isMetroStop {
			normMetroPrimary = normalizeMetroBaseName(resolvedName)
		}
		degLat := 0.0022
		degLon := 0.0030
		if isTrainStation {
			degLat = 0.0045
			degLon = 0.0060
		}

		for _, lf := range loadedFeeds {
			if lf.cfg == nil {
				continue
			}
			var candEntries []gtfspkg.StopEntry
			if lf.staticIdx != nil {
				for cid, meta := range lf.staticIdx.Stops {
					if math.Abs(meta.Lat-*resolvedLat) > degLat || math.Abs(meta.Lon-*resolvedLon) > degLon {
						continue
					}
					candEntries = append(candEntries, gtfspkg.StopEntry{StopID: cid, Meta: meta})
				}
			} else if lf.hasSQLite {
				if rows, err := s.sqliteStore.QueryStopsInBBox(lf.feedID, *resolvedLat-degLat, *resolvedLat+degLat, *resolvedLon-degLon, *resolvedLon+degLon); err == nil {
					for _, row := range rows {
						candEntries = append(candEntries, gtfspkg.StopEntry{StopID: row.StopID, Meta: row.Meta})
					}
				}
			}

			for _, ce := range candEntries {
				candID, meta := ce.StopID, ce.Meta
				sibKey := lf.feedID + ":" + candID
				if _, seen := seenSiblingKeys[sibKey]; seen {
					continue
				}
				sibType := s.resolveStopVehicleType(lf.feedID, candID, meta.Name, lf.cfg, lf.staticIdx)
				if isTrainStation && sibType != models.VehicleTrain {
					continue
				}
				if isMetroStop && sibType != models.VehicleMetro {
					continue
				}
				if !isTrainStation && !isMetroStop && (sibType == models.VehicleMetro || sibType == models.VehicleTrain) {
					continue
				}
				distM := geo.HaversineMeters(*resolvedLat, *resolvedLon, meta.Lat, meta.Lon)
				sameName := normPrimary != "" && normalizeStopName(meta.Name) == normPrimary
				sameMetroName := isMetroStop && normMetroPrimary != "" && normalizeMetroBaseName(meta.Name) == normMetroPrimary
				isDirectChild := isTrainStation && sibType == models.VehicleTrain && meta.ParentStation != "" &&
					(meta.ParentStation == stopID || meta.ParentStation == baseStopID || meta.ParentStation == resolvedParentStation)
				sameBase := canonicalStationBaseID(candID) == baseStopID && distM <= 450
				crossFeedTrain := isTrainStation && sibType == models.VehicleTrain && lf.feedID != resolvedFeedID && distM <= 160
				matchedTrainRadius := isTrainStation && sibType == models.VehicleTrain && sameName && distM <= 380
				matchedMetroRadius := isMetroStop && sibType == models.VehicleMetro && (sameName || sameMetroName) && distM <= 160

				if isDirectChild || sameBase || crossFeedTrain || matchedTrainRadius || matchedMetroRadius || distM <= 80 || (sameName && distM <= 140) {
					seenSiblingKeys[sibKey] = struct{}{}
					sibData := collectForPole(candID, meta.Code)
					sHead := sibData.headsigns
					if sHead == nil {
						sHead = []string{}
					}
					sLines := sibData.lines
					if sLines == nil {
						sLines = []string{}
					}
					siblingStops = append(siblingStops, models.SiblingStopInfo{
						StopID:         candID,
						StopCode:       meta.Code,
						StopName:       meta.Name,
						Desc:           meta.Desc,
						FeedID:         lf.feedID,
						Lat:            meta.Lat,
						Lon:            meta.Lon,
						DistanceMeters: math.Round(distM),
						DirectionLabel: sibData.directionLabel,
						Headsigns:      sHead,
						Lines:          sLines,
					})
				}
			}
		}

		sort.SliceStable(siblingStops, func(i, j int) bool {
			ai, aj := 1, 1
			if len(siblingStops[i].Lines) > 0 {
				ai = 0
			}
			if len(siblingStops[j].Lines) > 0 {
				aj = 0
			}
			if ai != aj {
				return ai < aj
			}
			if siblingStops[i].DistanceMeters != siblingStops[j].DistanceMeters {
				return siblingStops[i].DistanceMeters < siblingStops[j].DistanceMeters
			}
			return siblingStops[i].StopID < siblingStops[j].StopID
		})
	}

	cappedSiblings := siblingStops
	if len(cappedSiblings) > 6 {
		cappedSiblings = cappedSiblings[:6]
	}
	arrivalSiblings := cappedSiblings
	if isTrainStation {
		arrivalSiblings = siblingStops
		if len(arrivalSiblings) > 24 {
			arrivalSiblings = arrivalSiblings[:24]
		}
	}

	mergeSiblings := isTrainStation || isMetroStop
	if opts.IncludeSiblings != nil {
		mergeSiblings = *opts.IncludeSiblings
	}

	combinedArrivals := append([]models.StopArrivalInfo(nil), primaryData.arrivals...)
	allLinesSet := make(map[string]struct{}, len(primaryData.lines))
	var allLinesList []string
	addGlobalLine := func(l string) {
		if l == "" {
			return
		}
		if _, ok := allLinesSet[l]; !ok {
			allLinesSet[l] = struct{}{}
			allLinesList = append(allLinesList, l)
		}
	}
	for _, l := range primaryData.lines {
		addGlobalLine(l)
	}

	platformTagByStop := make(map[string]string)
	formatPlatformTag := func(sid, code, dirLabel string, distM *float64) string {
		if isTrainStation {
			if m := rePlatformNumExtract.FindStringSubmatch(sid); len(m) > 1 {
				return "Bin. " + m[1]
			}
			return ""
		}
		var parts []string
		if code != "" {
			parts = append(parts, "#"+code)
		} else {
			parts = append(parts, "#"+sid)
		}
		if dirLabel != "" {
			parts = append(parts, dirLabel)
		} else if distM != nil {
			parts = append(parts, fmt.Sprintf("%.0fm", *distM))
		}
		return strings.Join(parts, " · ")
	}

	if mergeSiblings && len(arrivalSiblings) > 0 {
		primaryTag := formatPlatformTag(stopID, resolvedCode, primaryData.directionLabel, nil)
		if primaryTag != "" {
			platformTagByStop[stopID] = primaryTag
		}
		for i := range combinedArrivals {
			combinedArrivals[i].PlatformLabel = primaryTag
		}
		for _, sib := range arrivalSiblings {
			sibData := collectForPole(sib.StopID, sib.StopCode)
			d := sib.DistanceMeters
			sibTag := formatPlatformTag(sib.StopID, sib.StopCode, sib.DirectionLabel, &d)
			if sibTag != "" {
				platformTagByStop[sib.StopID] = sibTag
			}
			for _, l := range sibData.lines {
				addGlobalLine(l)
			}
			for _, a := range sibData.arrivals {
				a.PlatformLabel = sibTag
				combinedArrivals = append(combinedArrivals, a)
			}
		}
	}

	poleIDsToResolve := make(map[string]struct{})
	poleIDsToResolve[stopID] = struct{}{}
	if mergeSiblings {
		for _, sib := range arrivalSiblings {
			poleIDsToResolve[sib.StopID] = struct{}{}
		}
	}

	if len(poleIDsToResolve) > 0 {
		seenTripKeys := make(map[string]struct{}, len(combinedArrivals))
		platformByStop := make(map[string]string, len(platformTagByStop))
		for k, v := range platformTagByStop {
			platformByStop[k] = v
		}
		for _, a := range combinedArrivals {
			if a.TripID != "" {
				sid := a.StopID
				if sid == "" {
					sid = stopID
				}
				seenTripKeys[sid+":"+a.TripID] = struct{}{}
			}
			if a.StopID != "" && a.PlatformLabel != "" {
				if _, ok := platformByStop[a.StopID]; !ok {
					platformByStop[a.StopID] = a.PlatformLabel
				}
			}
		}

		for _, lf := range loadedFeeds {
			if lf.cfg == nil {
				continue
			}
			hasStaticBack := (lf.cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(lf.cfg.StaticGTFSURL)) ||
				lf.hasSQLite ||
				s.hasAnyCachedStopSchedule(lf.feedID, poleIDsToResolve)
			if !hasStaticBack {
				continue
			}
			matchingStopsForFeed := make(map[string]struct{})
			for pid := range poleIDsToResolve {
				if _, covered := schedProviderCoveredStops[lf.feedID+":"+pid]; covered {
					continue
				}
				if _, ok := lookupStop(lf, pid); ok {
					matchingStopsForFeed[pid] = struct{}{}
				}
			}
			if len(matchingStopsForFeed) == 0 {
				continue
			}

			stopSchedules := s.loadStaticStopTimesForStops(ctx, lf.cfg, matchingStopsForFeed)
			if len(stopSchedules) == 0 {
				continue
			}

			dayInfo := gtfspkg.GetZonedDayInfo(getFeedTimezone(lf), now)
			var activeToday, activeYesterday, activeTomorrow map[string]struct{}
			var hasCalToday, hasCalYest, hasCalTom bool
			if lf.staticIdx != nil {
				activeToday, hasCalToday = gtfspkg.GetActiveServiceIDsForDate(lf.staticIdx, dayInfo.Today, dayInfo.WeekdayIdx)
				activeYesterday, hasCalYest = gtfspkg.GetActiveServiceIDsForDate(lf.staticIdx, dayInfo.Yesterday, dayInfo.YesterdayWeekdayIdx)
				activeTomorrow, hasCalTom = gtfspkg.GetActiveServiceIDsForDate(lf.staticIdx, dayInfo.Tomorrow, dayInfo.TomorrowWeekdayIdx)
			} else if lf.hasSQLite {
				if set, err := s.sqliteStore.GetActiveServiceIDs(lf.feedID, dayInfo.Today, dayInfo.WeekdayIdx); err == nil && len(set) > 0 {
					activeToday, hasCalToday = set, true
				}
				if set, err := s.sqliteStore.GetActiveServiceIDs(lf.feedID, dayInfo.Yesterday, dayInfo.YesterdayWeekdayIdx); err == nil && len(set) > 0 {
					activeYesterday, hasCalYest = set, true
				}
				if set, err := s.sqliteStore.GetActiveServiceIDs(lf.feedID, dayInfo.Tomorrow, dayInfo.TomorrowWeekdayIdx); err == nil && len(set) > 0 {
					activeTomorrow, hasCalTom = set, true
				}
			}

			resolveSchedEpoch := func(tripID string, tMeta *gtfspkg.GtfsTripMeta, sec int) (int64, bool) {
				svcID := ""
				if tMeta != nil {
					svcID = tMeta.ServiceID
				}
				okToday := !hasCalToday || svcID == ""
				if hasCalToday && svcID != "" {
					_, okToday = activeToday[svcID]
				}
				todayMs := dayInfo.MidnightEpochMs + int64(sec)*1000
				if okToday && (!hasCalYest || sec < 86_400 || math.Abs(float64(todayMs-now)) < 6*3600_000) {
					return todayMs, true
				}
				if sec >= 86_400 {
					okYest := !hasCalYest || svcID == ""
					if hasCalYest && svcID != "" {
						_, okYest = activeYesterday[svcID]
					}
					yestMs := dayInfo.YesterdayMidnightEpochMs + int64(sec)*1000
					if okYest && math.Abs(float64(yestMs-now)) < 4*3600_000 {
						return yestMs, true
					}
				}
				if okToday {
					return todayMs, true
				}
				return 0, false
			}

			// 1) Fill missing timestamps onto existing RT/live entries
			for i := range combinedArrivals {
				a := &combinedArrivals[i]
				if a.ScheduledTimeMs != nil && a.RealTimeMs != nil {
					continue
				}
				if a.TripID == "" || a.StopID == "" {
					continue
				}
				byTrip := stopSchedules[a.StopID]
				schedEntry, okS := byTrip[a.TripID]
				if !okS {
					continue
				}
				schedMs := dayInfo.MidnightEpochMs + int64(schedEntry.sec)*1000
				delayMs := int64(0)
				if a.DelaySec != nil {
					delayMs = int64(*a.DelaySec) * 1000
				}
				rtMs := schedMs + delayMs
				a.ScheduledTimeMs = &schedMs
				a.RealTimeMs = &rtMs
				liveV, hasLiveV := vehiclesByTrip[a.TripID]
				isAncient := rtMs < now-15*60_000
				enRouteBefore := !isAncient && hasLiveV && liveV.Meta != nil && liveV.Meta.StopSequence != nil && schedEntry.seq != nil && *liveV.Meta.StopSequence <= *schedEntry.seq
				a.IsPassed = boolPtr(!enRouteBefore && rtMs < now-90_000)
			}

			// 2) Add upcoming & recent passed trips active today
			var addedUpcoming, addedPassed []models.StopArrivalInfo
			emittedSchedKeys := make(map[string]struct{})
			for sid, byTrip := range stopSchedules {
				stopMeta, _ := lookupStop(lf, sid)
				platLabel := platformByStop[sid]
				stopNameForResolve := firstNonEmptyStr(stopMeta.Name, resolvedName)
				resolvedStopType := s.resolveStopVehicleType(lf.feedID, sid, stopNameForResolve, lf.cfg, lf.staticIdx)

				for tripID, schedEntry := range byTrip {
					key := sid + ":" + tripID
					if _, dup := seenTripKeys[key]; dup {
						continue
					}
					tMeta, rMeta := getTripAndRouteMeta(lf, tripID, "")
					var routeType *int
					var rawShort, longName string
					if rMeta != nil {
						routeType = rMeta.RouteType
						rawShort = rMeta.ShortName
						longName = rMeta.LongName
					}
					if rawShort == "" && tMeta != nil {
						rawShort = tMeta.RouteID
					}
					isMetroRoute := routeType != nil && (*routeType == 1 || *routeType == 401 || *routeType == 402)
					if !isMetroStop && !isTrainStation && resolvedStopType != models.VehicleMetro && isMetroRoute {
						continue
					}
					schedMs, okEpoch := resolveSchedEpoch(tripID, tMeta, schedEntry.sec)
					if !okEpoch {
						continue
					}

					withinLiveHorizon := math.Abs(float64(schedMs-now)) <= 5*3600_000
					var tuEntry *cachedTripUpdateEntry
					if withinLiveHorizon && lf.tuFeed != nil {
						tuEntry = lf.tuFeed.byTripId[tripID]
					}
					var tuStopMatch *cachedTripUpdateStop
					if tuEntry != nil {
						for ui := range tuEntry.stopUpdates {
							su := &tuEntry.stopUpdates[ui]
							if (su.stopID != "" && su.stopID == sid) || (su.sequence != nil && schedEntry.seq != nil && *su.sequence == *schedEntry.seq) {
								tuStopMatch = su
								break
							}
						}
					}
					if tuStopMatch != nil && tuStopMatch.isSkipped {
						continue
					}

					liveV, hasLiveV := vehiclesByTrip[tripID]
					if !withinLiveHorizon {
						hasLiveV = false
					}
					isAncient := schedMs < now-15*60_000
					enRouteBefore := !isAncient && hasLiveV && liveV.Meta != nil && liveV.Meta.StopSequence != nil && schedEntry.seq != nil && *liveV.Meta.StopSequence <= *schedEntry.seq

					var rawDelay *int
					if tuStopMatch != nil && tuStopMatch.delaySec != nil {
						rawDelay = tuStopMatch.delaySec
					} else if tuEntry != nil {
						rawDelay = tuEntry.delaySec
					}
					var effDelay *int
					if rawDelay != nil && math.Abs(float64(*rawDelay)) <= 4*3600 {
						d := *rawDelay
						effDelay = &d
					}
					var validTuArr *int64
					if tuStopMatch != nil && tuStopMatch.arrivalTimeMs != nil && math.Abs(float64(*tuStopMatch.arrivalTimeMs-schedMs)) <= 4*3600_000 {
						v := *tuStopMatch.arrivalTimeMs
						validTuArr = &v
					}
					rtMs := schedMs
					if validTuArr != nil {
						rtMs = *validTuArr
					} else if effDelay != nil {
						rtMs = schedMs + int64(*effDelay)*1000
					}

					if enRouteBefore && rtMs < now {
						stopsAway := 1
						if schedEntry.seq != nil && liveV.Meta != nil && liveV.Meta.StopSequence != nil {
							diff := *schedEntry.seq - *liveV.Meta.StopSequence
							if diff > stopsAway {
								stopsAway = diff
							}
						}
						if stopsAway > 25 {
							stopsAway = 25
						}
						estMs := now + int64(stopsAway)*60_000
						if estMs > rtMs {
							rtMs = estMs
						}
					}

					endOfServiceMs := dayInfo.MidnightEpochMs + 29*3600_000
					if schedMs < dayInfo.MidnightEpochMs && rtMs < now-35*60_000 {
						continue
					}
					if schedMs > endOfServiceMs {
						continue
					}

					isPassed := !enRouteBefore && rtMs < now-90_000
					line, classType := classifyRouteMeta(lf.cfg, rawShort, longName, routeType)
					if line == "" {
						line = "?"
					}
					destLabel := ""
					if tMeta != nil {
						destLabel = strings.TrimSpace(tMeta.Headsign)
					}
					if destLabel == "" {
						destLabel = longName
					}
					schedDedupKey := fmt.Sprintf("%s|%s|%d|%s", sid, line, schedMs, normalizeStopName(destLabel))
					if _, dup := emittedSchedKeys[schedDedupKey]; dup {
						continue
					}
					vType := classType
					if isMetroRoute {
						vType = models.VehicleMetro
					} else if vType == "" {
						vType = resolvedStopType
					}

					seenTripKeys[key] = struct{}{}
					emittedSchedKeys[schedDedupKey] = struct{}{}
					addGlobalLine(line)

					finalDelay := effDelay
					if finalDelay == nil && enRouteBefore && rtMs > schedMs {
						d := int(math.Round(float64(rtMs-schedMs) / 1000.0))
						finalDelay = &d
					}
					liveVID := ""
					effVType := vType
					op := lf.cfg.Operator
					src := lf.feedID
					if hasLiveV {
						liveVID = liveV.ID
						effVType = liveV.Type
						if liveV.Meta != nil {
							op = firstNonEmptyStr(liveV.Meta.Operator, op)
							src = firstNonEmptyStr(liveV.Meta.Source, src)
						}
					}
					item := models.StopArrivalInfo{
						TripID:          tripID,
						VehicleID:       liveVID,
						VehicleType:     effVType,
						Line:            line,
						Operator:        op,
						Source:          src,
						Destination:     destLabel,
						StopID:          sid,
						StopCode:        stopMeta.Code,
						PlatformLabel:   platLabel,
						ScheduledTimeMs: int64Ptr(schedMs),
						RealTimeMs:      int64Ptr(rtMs),
						DelaySec:        finalDelay,
						IsCancelled:     boolPtrIfTrue(tuEntry != nil && tuEntry.isCancelled),
						IsLive:          boolPtr(hasLiveV || tuEntry != nil),
						IsPassed:        boolPtr(isPassed),
					}
					if isPassed {
						addedPassed = append(addedPassed, item)
					} else {
						addedUpcoming = append(addedUpcoming, item)
					}
				}
			}

			// 3) Late-night / end-of-day tomorrow morning continuation
			existingUpcomingCount := 0
			for _, a := range combinedArrivals {
				if a.IsPassed == nil || !*a.IsPassed {
					existingUpcomingCount++
				}
			}
			var tomorrowStatic []models.StopArrivalInfo
			localElapsedMs := now - dayInfo.MidnightEpochMs
			if (localElapsedMs >= 20*3600_000 && existingUpcomingCount+len(addedUpcoming) < 12) ||
				(localElapsedMs >= 16*3600_000 && existingUpcomingCount+len(addedUpcoming) == 0) {
				tomorrowEndMs := dayInfo.TomorrowMidnightEpochMs + 24*3600_000
				for sid, byTrip := range stopSchedules {
					stopMeta, _ := lookupStop(lf, sid)
					platLabel := platformByStop[sid]
					resolvedStopType := s.resolveStopVehicleType(lf.feedID, sid, firstNonEmptyStr(stopMeta.Name, resolvedName), lf.cfg, lf.staticIdx)
					for tripID, schedEntry := range byTrip {
						if schedEntry.sec >= 86_400 {
							continue
						}
						nextKey := sid + ":" + tripID + ":next"
						if _, dup := seenTripKeys[nextKey]; dup {
							continue
						}
						tMeta, rMeta := getTripAndRouteMeta(lf, tripID, "")
						if hasCalTom && (tMeta == nil || tMeta.ServiceID == "") {
							continue
						}
						if hasCalTom && tMeta != nil {
							if _, okSvc := activeTomorrow[tMeta.ServiceID]; !okSvc {
								continue
							}
						}
						var routeType *int
						var rawShort, longName string
						if rMeta != nil {
							routeType = rMeta.RouteType
							rawShort = rMeta.ShortName
							longName = rMeta.LongName
						}
						if rawShort == "" && tMeta != nil {
							rawShort = tMeta.RouteID
						}
						isMetroRoute := routeType != nil && (*routeType == 1 || *routeType == 401 || *routeType == 402)
						if !isMetroStop && !isTrainStation && resolvedStopType != models.VehicleMetro && isMetroRoute {
							continue
						}
						schedMs := dayInfo.TomorrowMidnightEpochMs + int64(schedEntry.sec)*1000
						minFloor := now
						if dayInfo.TomorrowMidnightEpochMs > minFloor {
							minFloor = dayInfo.TomorrowMidnightEpochMs
						}
						if schedMs <= minFloor || schedMs > tomorrowEndMs {
							continue
						}
						line, classType := classifyRouteMeta(lf.cfg, rawShort, longName, routeType)
						if line == "" {
							line = "?"
						}
						routeKey := line
						if tMeta != nil && tMeta.RouteID != "" {
							routeKey = tMeta.RouteID
						}
						dedupKey := fmt.Sprintf("%s|%s|%d", sid, routeKey, schedMs)
						if _, dup := emittedSchedKeys[dedupKey]; dup {
							continue
						}
						vType := classType
						if isMetroRoute {
							vType = models.VehicleMetro
						} else if vType == "" {
							vType = resolvedStopType
						}
						seenTripKeys[nextKey] = struct{}{}
						emittedSchedKeys[dedupKey] = struct{}{}
						addGlobalLine(line)

						dest := ""
						if tMeta != nil {
							dest = strings.TrimSpace(tMeta.Headsign)
						}
						if dest == "" {
							dest = longName
						}
						tomorrowStatic = append(tomorrowStatic, models.StopArrivalInfo{
							TripID:          tripID,
							VehicleType:     vType,
							Line:            line,
							Operator:        lf.cfg.Operator,
							Source:          lf.feedID,
							Destination:     dest,
							StopID:          sid,
							StopCode:        stopMeta.Code,
							PlatformLabel:   platLabel,
							ScheduledTimeMs: int64Ptr(schedMs),
							RealTimeMs:      int64Ptr(schedMs),
							IsLive:          boolPtr(false),
							IsPassed:        boolPtr(false),
						})
					}
				}
				sort.SliceStable(tomorrowStatic, func(i, j int) bool {
					return int64PtrVal(tomorrowStatic[i].ScheduledTimeMs) < int64PtrVal(tomorrowStatic[j].ScheduledTimeMs)
				})
			}

			sort.SliceStable(addedUpcoming, func(i, j int) bool {
				return effectiveArrivalMs(addedUpcoming[i]) < effectiveArrivalMs(addedUpcoming[j])
			})
			sort.SliceStable(addedPassed, func(i, j int) bool {
				return effectiveArrivalMs(addedPassed[i]) > effectiveArrivalMs(addedPassed[j])
			})

			tomLimit := len(tomorrowStatic)
			if tomLimit > 120 {
				tomLimit = 120
			}
			upcomingWithTom := append(addedUpcoming, tomorrowStatic[:tomLimit]...)
			remainingSlot := 600 - len(upcomingWithTom)
			if remainingSlot < 0 {
				remainingSlot = 0
			}
			if remainingSlot > len(addedPassed) {
				remainingSlot = len(addedPassed)
			}
			recentPassed := make([]models.StopArrivalInfo, remainingSlot)
			for i := 0; i < remainingSlot; i++ {
				recentPassed[i] = addedPassed[remainingSlot-1-i]
			}
			combinedArrivals = append(combinedArrivals, upcomingWithTom...)
			combinedArrivals = append(combinedArrivals, recentPassed...)
		}
	}

	// Deduplicate redundant untimed (--:--) entries whenever timed arrivals exist
	timedLineDestKeys := make(map[string]struct{})
	for _, a := range combinedArrivals {
		if a.RealTimeMs != nil || a.ScheduledTimeMs != nil {
			timedLineDestKeys[a.Line+"|"+a.Destination] = struct{}{}
		}
	}
	untimedCountPerKey := make(map[string]int)
	filteredArrivals := make([]models.StopArrivalInfo, 0, len(combinedArrivals))
	todayMidnightApprox := localMidnightEpochMs(now)
	for _, a := range combinedArrivals {
		tPtr := firstNonNilInt64(a.RealTimeMs, a.ScheduledTimeMs)
		if tPtr == nil {
			k := a.Line + "|" + a.Destination
			if _, hasTimed := timedLineDestKeys[k]; hasTimed {
				continue
			}
			if untimedCountPerKey[k] >= 1 {
				continue
			}
			untimedCountPerKey[k]++
		} else if *tPtr < todayMidnightApprox-4*3600_000 {
			continue
		}
		filteredArrivals = append(filteredArrivals, a)
	}

	sortArrivalsChronological(filteredArrivals)

	// Per-line fairness up to 600 items
	perLinePicked := make(map[string]int)
	var guaranteed, overflow []models.StopArrivalInfo
	for _, a := range filteredArrivals {
		if a.IsPassed == nil || !*a.IsPassed {
			if perLinePicked[a.Line] < 12 {
				guaranteed = append(guaranteed, a)
				perLinePicked[a.Line]++
				continue
			}
		}
		overflow = append(overflow, a)
	}
	slicedArrivals := append(guaranteed, overflow...)
	if len(slicedArrivals) > 600 {
		slicedArrivals = slicedArrivals[:600]
	}
	sortArrivalsChronological(slicedArrivals)

	// Enrich rail origin & terminal arrival detection (capolinea)
	normResolvedStation := normalizeStopName(resolvedName)
	if isTrainStation {
		tripsByFeed := make(map[string]map[string]struct{})
		for _, a := range slicedArrivals {
			if a.VehicleType != models.VehicleTrain || a.TripID == "" || a.Source == "" {
				continue
			}
			set, ok := tripsByFeed[a.Source]
			if !ok {
				set = make(map[string]struct{})
				tripsByFeed[a.Source] = set
			}
			if len(set) < 220 {
				set[a.TripID] = struct{}{}
			}
		}
		for fid, tripIDs := range tripsByFeed {
			lf, okLF := loadedByFeedID[fid]
			if !okLF || lf.cfg == nil {
				continue
			}
			tripMap := s.loadBatchTripStopTimes(ctx, lf.cfg, tripIDs)
			if len(tripMap) == 0 {
				continue
			}
			for i := range slicedArrivals {
				a := &slicedArrivals[i]
				if a.Source != fid || a.TripID == "" {
					continue
				}
				seqList := tripMap[a.TripID]
				if len(seqList) < 2 {
					continue
				}
				firstStop := seqList[0]
				lastStop := seqList[len(seqList)-1]
				firstMeta, okF := lookupStop(lf, firstStop.stopID)
				lastMeta, okL := lookupStop(lf, lastStop.stopID)
				if okF && firstMeta.Name != "" && a.Origin == "" {
					a.Origin = firstMeta.Name
				}
				isAtLast := lastStop.stopID == a.StopID ||
					(normResolvedStation != "" && okL && lastMeta.Name != "" && normalizeStopName(lastMeta.Name) == normResolvedStation)
				if isAtLast {
					a.Movement = "arrival"
				} else {
					a.Movement = "departure"
				}
			}
		}
	}

	for i := range slicedArrivals {
		a := &slicedArrivals[i]
		if (a.VehicleType == models.VehicleTrain || isTrainStation) && a.Movement == "" {
			destNorm := normalizeStopName(a.Destination)
			if len(normResolvedStation) >= 3 && destNorm == normResolvedStation {
				a.Movement = "arrival"
			} else {
				a.Movement = "departure"
			}
		}
	}

	// Viaggiatreno live board overlay for Italian railway stations
	if isTrainStation && resolvedName != "" && s.allowViaggiatreno &&
		resolvedLat != nil && resolvedLon != nil &&
		*resolvedLat >= 35 && *resolvedLat <= 48 && *resolvedLon >= 6 && *resolvedLon <= 19 {
		vtCtx, vtCancel := context.WithTimeout(ctx, 1200*time.Millisecond)
		hints := s.viaggiatreno.GetStationTrainHints(vtCtx, resolvedName)
		vtCancel()
		if len(hints) > 0 {
			updatedTiming := false
			matchedHintKeys := make(map[string]struct{}, len(hints))
			for i := range slicedArrivals {
				a := &slicedArrivals[i]
				hint, okH := matchViaggiatrenoHint(hints, a.Line, a.TripID, a.VehicleID)
				if !okH {
					continue
				}
				matchedHintKeys[hint.TrainNumber] = struct{}{}
				if hint.ConfirmedPlatform != "" {
					a.ConfirmedPlatform = hint.ConfirmedPlatform
					a.PlatformLabel = hint.ConfirmedPlatform
					a.IsPlatformConfirmed = boolPtr(true)
				}
				if hint.AtPlatform {
					a.AtPlatform = boolPtr(true)
				}
				if hint.Arrived {
					a.IsPassed = boolPtr(true)
					a.AtPlatform = boolPtr(false)
				} else if a.IsPassed != nil && *a.IsPassed {
					tVal := effectiveArrivalMs(*a)
					if tVal > now-60_000 || (a.AtPlatform != nil && *a.AtPlatform) {
						a.IsPassed = boolPtr(false)
					}
				}
				if hint.ScheduledPlatform != "" {
					a.ScheduledPlatform = hint.ScheduledPlatform
					if a.ConfirmedPlatform == "" {
						a.PlatformLabel = hint.ScheduledPlatform
						a.IsPlatformConfirmed = boolPtr(false)
					}
				} else if a.PlatformLabel == "" && hint.Platform != "" {
					a.PlatformLabel = formatViaggiatrenoPlatform(hint.Platform)
					a.IsPlatformConfirmed = boolPtr(hint.IsPlatformConfirmed)
				}
				if hint.Origin != "" && a.Origin == "" {
					a.Origin = hint.Origin
				}
				if hint.Board == "arrival" {
					a.Movement = "arrival"
				} else if hint.Board == "departure" {
					a.Movement = "departure"
				}
				if hint.Category != "" && reRailGenericCategory.MatchString(strings.TrimSpace(a.Line)) {
					a.Line = hint.Category
					addGlobalLine(a.Line)
				}
				if hint.TrainNumber != "" && reRailBrandPrefix.MatchString(strings.TrimSpace(a.Line)) {
					prefix := strings.ToUpper(strings.TrimSpace(a.Line))
					if !strings.Contains(prefix, hint.TrainNumber) {
						a.Line = prefix + " " + hint.TrainNumber
						addGlobalLine(a.Line)
					}
				}
				if hint.Cancelled {
					a.IsCancelled = boolPtr(true)
					a.IsLive = boolPtr(true)
					updatedTiming = true
				}
				if hint.DelaySec != nil && (a.DelaySec == nil || ((a.IsLive == nil || !*a.IsLive) && *hint.DelaySec != 0)) {
					d := *hint.DelaySec
					a.DelaySec = &d
					baseSched := firstNonNilInt64(a.ScheduledTimeMs, hint.ScheduledTimeMs, a.RealTimeMs)
					if baseSched != nil {
						bs := *baseSched
						rt := bs + int64(d)*1000
						a.ScheduledTimeMs = &bs
						a.RealTimeMs = &rt
						if hint.Arrived {
							a.IsPassed = boolPtr(true)
						} else if (a.AtPlatform != nil && *a.AtPlatform) || rt > now-60_000 {
							a.IsPassed = boolPtr(false)
						} else {
							a.IsPassed = boolPtr(rt < now-45_000)
						}
					}
					a.IsLive = boolPtr(true)
					updatedTiming = true
				}
			}

			for tNum, hint := range hints {
				if _, matched := matchedHintKeys[tNum]; matched {
					continue
				}
				schedPtr := hint.ScheduledTimeMs
				if schedPtr == nil && hint.RealTimeMs != nil {
					d := int64(0)
					if hint.DelaySec != nil {
						d = int64(*hint.DelaySec) * 1000
					}
					v := *hint.RealTimeMs - d
					schedPtr = &v
				}
				realPtr := hint.RealTimeMs
				if realPtr == nil && schedPtr != nil {
					d := int64(0)
					if hint.DelaySec != nil {
						d = int64(*hint.DelaySec) * 1000
					}
					v := *schedPtr + d
					realPtr = &v
				}
				tPtr := firstNonNilInt64(realPtr, schedPtr)
				if tPtr == nil {
					continue
				}
				tTime := *tPtr
				if tTime < now-3*3600_000 || tTime > now+6*3600_000 {
					continue
				}
				mov := "departure"
				if hint.Board == "arrival" {
					mov = "arrival"
				}
				linePrefix := hint.Category
				if linePrefix == "" {
					linePrefix = "REG"
				}
				line := linePrefix + " " + tNum
				addGlobalLine(line)
				isPassed := false
				if hint.Arrived {
					isPassed = true
				} else if !(hint.AtPlatform || tTime > now-60_000) {
					isPassed = tTime < now-45_000
				}
				srcFeed := resolvedFeedID
				if srcFeed == "" {
					srcFeed = "italia-trenitalia"
				}
				dest := hint.Destination
				if dest == "" {
					dest = resolvedName
				}
				slicedArrivals = append(slicedArrivals, models.StopArrivalInfo{
					Source:              srcFeed,
					StopID:              stopID,
					TripID:              "vt:" + tNum,
					Line:                line,
					Destination:         dest,
					Origin:              hint.Origin,
					Movement:            mov,
					ScheduledTimeMs:     schedPtr,
					RealTimeMs:          realPtr,
					DelaySec:            hint.DelaySec,
					IsPassed:            boolPtr(isPassed),
					IsCancelled:         boolPtr(hint.Cancelled),
					IsLive:              boolPtr(true),
					AtPlatform:          boolPtr(hint.AtPlatform),
					PlatformLabel:       hint.Platform,
					ScheduledPlatform:   hint.ScheduledPlatform,
					ConfirmedPlatform:   hint.ConfirmedPlatform,
					IsPlatformConfirmed: boolPtr(hint.IsPlatformConfirmed),
					VehicleType:         models.VehicleTrain,
				})
				updatedTiming = true
			}

			for i := range slicedArrivals {
				a := &slicedArrivals[i]
				if a.VehicleType == models.VehicleTrain && reRailBrandPrefix.MatchString(strings.TrimSpace(a.Line)) {
					if rawTrainNum := extractRailTrainNumber(a.TripID, a.VehicleID); len(rawTrainNum) >= 2 {
						a.Line = strings.ToUpper(strings.TrimSpace(a.Line)) + " " + rawTrainNum
						addGlobalLine(a.Line)
					}
				}
			}
			if updatedTiming {
				sortArrivalsChronological(slicedArrivals)
			}
		}
	}

	dedupedArrivals := DeduplicateStationArrivals(slicedArrivals, isTrainStation)
	slicedArrivals = dedupedArrivals
	if slicedArrivals == nil {
		slicedArrivals = []models.StopArrivalInfo{}
	}

	// Build route shapes + serving vehicle IDs
	servingSet := make(map[string]struct{})
	var servingIDs []string
	addServing := func(id string) {
		if id == "" {
			return
		}
		if _, ok := servingSet[id]; !ok {
			servingSet[id] = struct{}{}
			servingIDs = append(servingIDs, id)
		}
	}

	lineVehicleMap := make(map[string]map[string]struct{})
	lineTypeMap := make(map[string]models.VehicleType)
	lineFeedMap := make(map[string]string)

	var primaryFeedType models.VehicleType
	if primaryFeedCfg != nil {
		primaryFeedType = primaryFeedCfg.DefaultType
	}

	for _, a := range slicedArrivals {
		upperLine := strings.ToUpper(strings.TrimSpace(a.Line))
		if _, ok := lineTypeMap[upperLine]; !ok {
			lineTypeMap[upperLine] = a.VehicleType
		}
		if a.VehicleID != "" {
			addServing(a.VehicleID)
			set, ok := lineVehicleMap[upperLine]
			if !ok {
				set = make(map[string]struct{})
				lineVehicleMap[upperLine] = set
			}
			set[a.VehicleID] = struct{}{}
			if _, okF := lineFeedMap[upperLine]; !okF {
				src := strings.SplitN(a.VehicleID, ":", 2)[0]
				if s.getFeed(src) != nil {
					lineFeedMap[upperLine] = src
				}
			}
		}
	}

	lineUpperSet := make(map[string]struct{}, len(allLinesList))
	for _, l := range allLinesList {
		lineUpperSet[strings.ToUpper(strings.TrimSpace(l))] = struct{}{}
	}
	allowedStopTypes := make(map[models.VehicleType]struct{}, len(lineTypeMap))
	for _, vt := range lineTypeMap {
		allowedStopTypes[vt] = struct{}{}
	}
	if len(allowedStopTypes) == 0 && primaryFeedType != "" {
		allowedStopTypes[primaryFeedType] = struct{}{}
	}

	for _, v := range candidateVehicles {
		if len(allowedStopTypes) > 0 {
			if _, ok := allowedStopTypes[v.Type]; !ok {
				continue
			}
		}
		vSrc := vehicleFeedSource(v)
		_, allowsTrain := allowedStopTypes[models.VehicleTrain]
		if resolvedFeedID != "" && vSrc != resolvedFeedID && len(allowedStopTypes) == 1 && !allowsTrain {
			continue
		}
		rawLine := strings.ToUpper(strings.TrimSpace(reStripOperatorPrefix.ReplaceAllString(vehicleLineKey(v), "")))
		stripped := rawLine
		if strings.HasSuffix(rawLine, "U") && len(rawLine) > 1 {
			stripped = rawLine[:len(rawLine)-1]
		}
		matchedLine := ""
		if _, ok := lineUpperSet[rawLine]; ok {
			matchedLine = rawLine
		} else if _, ok := lineUpperSet[stripped]; ok {
			matchedLine = stripped
		}
		if matchedLine != "" {
			addServing(v.ID)
			set, ok := lineVehicleMap[matchedLine]
			if !ok {
				set = make(map[string]struct{})
				lineVehicleMap[matchedLine] = set
			}
			set[v.ID] = struct{}{}
			if _, okF := lineFeedMap[matchedLine]; !okF && s.getFeed(vSrc) != nil {
				lineFeedMap[matchedLine] = vSrc
			}
		}
	}

	type branchCandidate struct {
		branchKey        string
		line             string
		headsign         string
		feedID           string
		vehicleType      models.VehicleType
		tripID           string
		shapeID          string
		stops            []models.StopLineBranchStop
		stopUpdatePoints []models.CoordPair
		vehicleIDs       map[string]struct{}
		fromFallback     bool
	}
	branchCandidates := make(map[string]*branchCandidate)
	var branchOrder []string
	coveredLines := make(map[string]struct{})

	sampleBranchStops := func(stopIDs []string, lf loadedFeedEntry) ([]models.StopLineBranchStop, []models.CoordPair) {
		var pts []models.CoordPair
		var bStops []models.StopLineBranchStop
		for i, sid := range stopIDs {
			sm, ok := lookupStop(lf, sid)
			if !ok {
				continue
			}
			pts = append(pts, models.CoordPair{sm.Lat, sm.Lon})
			term := i == len(stopIDs)-1
			bStops = append(bStops, models.StopLineBranchStop{
				ID:         sid,
				Name:       sm.Name,
				Lat:        sm.Lat,
				Lon:        sm.Lon,
				IsTerminus: &term,
			})
		}
		if len(pts) < 2 {
			return nil, nil
		}
		if len(bStops) <= 16 {
			return bStops, pts
		}
		step := (len(bStops) + 13) / 14
		var sampled []models.StopLineBranchStop
		for i, st := range bStops {
			if i == 0 || i == len(bStops)-1 || st.ID == stopID || i%step == 0 {
				sampled = append(sampled, st)
			}
		}
		return sampled, pts
	}

	registerBranchCandidate := func(line, headsign, feedID string, vType models.VehicleType, tripID, vehicleID string, fromFallback bool) {
		upperLine := strings.ToUpper(strings.TrimSpace(line))
		if upperLine == "" || feedID == "" {
			return
		}
		lf := loadedByFeedID[feedID]
		var tripMeta *gtfspkg.GtfsTripMeta
		if lf.staticIdx != nil && tripID != "" {
			if tm, ok := lf.staticIdx.Trips[tripID]; ok {
				tripMeta = &tm
			}
		} else if lf.hasSQLite && tripID != "" {
			if tCtx, err := s.sqliteStore.GetTripContext(feedID, tripID, "", "", 0, ""); err == nil && tCtx != nil {
				tripMeta = tCtx.TripMeta
			}
		}
		var tuEntry *cachedTripUpdateEntry
		if lf.tuFeed != nil && tripID != "" {
			tuEntry = lf.tuFeed.byTripId[tripID]
		}
		effRouteID := ""
		if tripMeta != nil {
			effRouteID = tripMeta.RouteID
		} else if tuEntry != nil {
			effRouteID = tuEntry.routeID
		}
		effDir := 0
		if tripMeta != nil {
			effDir = tripMeta.DirectionID
		}
		shapeID := ""
		if tripMeta != nil && tripMeta.ShapeID != "" {
			shapeID = tripMeta.ShapeID
		} else if effRouteID != "" && lf.staticIdx != nil {
			if fb, okFb := lf.staticIdx.RouteFallbackTrips[fmt.Sprintf("%s:%d", effRouteID, effDir)]; okFb && fb.ShapeID != "" {
				shapeID = fb.ShapeID
			} else if fb, okFb := lf.staticIdx.RouteFallbackTrips[effRouteID]; okFb && fb.ShapeID != "" {
				shapeID = fb.ShapeID
			}
		}
		if headsign == "" && tripMeta != nil {
			headsign = tripMeta.Headsign
		}

		branchKey := ""
		switch {
		case shapeID != "":
			branchKey = feedID + ":sh:" + shapeID
		case headsign != "":
			branchKey = feedID + ":" + upperLine + ":hs:" + strings.ToUpper(strings.TrimSpace(headsign))
		case tripID != "":
			branchKey = feedID + ":" + upperLine + ":tr:" + tripID
		default:
			branchKey = feedID + ":" + upperLine + ":fallback"
		}

		existing, ok := branchCandidates[branchKey]
		if !ok {
			maxBranches := 22
			if isTrainStation {
				maxBranches = 28
			}
			if len(branchCandidates) >= maxBranches {
				return
			}
			var bStops []models.StopLineBranchStop
			var stopPts []models.CoordPair
			if tuEntry != nil && len(tuEntry.stopUpdates) >= 2 {
				sids := make([]string, len(tuEntry.stopUpdates))
				for i, su := range tuEntry.stopUpdates {
					sids[i] = su.stopID
				}
				bStops, stopPts = sampleBranchStops(sids, lf)
			} else if tripID != "" {
				if cachedRows, okC := s.tripStopTimesCache.Get(feedID + ":" + tripID); okC && len(cachedRows) >= 2 {
					sids := make([]string, len(cachedRows))
					for i, r := range cachedRows {
						sids[i] = r.stopID
					}
					bStops, stopPts = sampleBranchStops(sids, lf)
				}
			}
			vSet := make(map[string]struct{})
			for vid := range lineVehicleMap[upperLine] {
				vSet[vid] = struct{}{}
			}
			existing = &branchCandidate{
				branchKey:        branchKey,
				line:             line,
				headsign:         headsign,
				feedID:           feedID,
				vehicleType:      vType,
				tripID:           tripID,
				shapeID:          shapeID,
				stops:            bStops,
				stopUpdatePoints: stopPts,
				vehicleIDs:       vSet,
				fromFallback:     fromFallback,
			}
			branchCandidates[branchKey] = existing
			branchOrder = append(branchOrder, branchKey)
			coveredLines[upperLine] = struct{}{}
		}
		if vehicleID != "" {
			existing.vehicleIDs[vehicleID] = struct{}{}
		}
	}

	for _, a := range slicedArrivals {
		upper := strings.ToUpper(strings.TrimSpace(a.Line))
		vSrc := ""
		if a.VehicleID != "" {
			vSrc = strings.SplitN(a.VehicleID, ":", 2)[0]
		}
		fID := ""
		if vSrc != "" && s.getFeed(vSrc) != nil {
			fID = vSrc
		} else if lf, ok := lineFeedMap[upper]; ok {
			fID = lf
		} else {
			fID = resolvedFeedID
		}
		registerBranchCandidate(a.Line, a.Destination, fID, a.VehicleType, a.TripID, a.VehicleID, false)
	}

	for _, v := range candidateVehicles {
		if _, ok := servingSet[v.ID]; !ok {
			continue
		}
		vSrc := vehicleFeedSource(v)
		rawLine := strings.TrimSpace(reStripOperatorPrefix.ReplaceAllString(vehicleLineKey(v), ""))
		lineLabel := rawLine
		if strings.HasSuffix(rawLine, "U") && len(rawLine) > 1 {
			lineLabel = rawLine[:len(rawLine)-1]
		}
		if lineLabel != "" && s.getFeed(vSrc) != nil {
			tid := ""
			if v.Meta != nil {
				tid = v.Meta.TripID
			}
			registerBranchCandidate(lineLabel, "", vSrc, v.Type, tid, v.ID, false)
		}
	}

	limitLines := len(allLinesList)
	if limitLines > 12 {
		limitLines = 12
	}
	for _, lineName := range allLinesList[:limitLines] {
		upper := strings.ToUpper(strings.TrimSpace(lineName))
		if _, covered := coveredLines[upper]; covered {
			continue
		}
		fID := lineFeedMap[upper]
		if fID == "" {
			fID = resolvedFeedID
		}
		if fID == "" {
			continue
		}
		vt := lineTypeMap[upper]
		if vt == "" {
			if cfg := s.getFeed(fID); cfg != nil {
				vt = cfg.DefaultType
			}
		}
		if vt == "" {
			vt = primaryFeedType
		}
		if vt == "" {
			vt = models.VehicleBus
		}
		registerBranchCandidate(lineName, "", fID, vt, "", "", true)
	}

	missingByFeed := make(map[string]map[string]struct{})
	for _, bk := range branchOrder {
		cand := branchCandidates[bk]
		if cand.shapeID != "" || len(cand.stopUpdatePoints) >= 2 || cand.tripID == "" {
			continue
		}
		lf := loadedByFeedID[cand.feedID]
		if lf.cfg != nil && ((lf.cfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(lf.cfg.StaticGTFSURL)) || lf.hasSQLite) {
			set, ok := missingByFeed[cand.feedID]
			if !ok {
				set = make(map[string]struct{})
				missingByFeed[cand.feedID] = set
			}
			set[cand.tripID] = struct{}{}
		}
	}

	if len(missingByFeed) > 0 {
		batchByFeed := make(map[string]map[string][]staticStopTimeEntry, len(missingByFeed))
		var bMu sync.Mutex
		var bWg sync.WaitGroup
		for fid, tids := range missingByFeed {
			lf := loadedByFeedID[fid]
			if lf.cfg == nil {
				continue
			}
			bWg.Add(1)
			go func(fID string, cfg *config.TransitFeedConfig, tSet map[string]struct{}) {
				defer bWg.Done()
				tCtx, tCancel := context.WithTimeout(ctx, 2500*time.Millisecond)
				defer tCancel()
				m := s.loadBatchTripStopTimes(tCtx, cfg, tSet)
				bMu.Lock()
				batchByFeed[fID] = m
				bMu.Unlock()
			}(fid, lf.cfg, tids)
		}
		bWg.Wait()

		for _, bk := range branchOrder {
			cand := branchCandidates[bk]
			if len(cand.stopUpdatePoints) >= 2 || cand.tripID == "" {
				continue
			}
			rows := batchByFeed[cand.feedID][cand.tripID]
			if len(rows) < 2 {
				continue
			}
			sids := make([]string, len(rows))
			for i, r := range rows {
				sids[i] = r.stopID
			}
			bStops, stopPts := sampleBranchStops(sids, loadedByFeedID[cand.feedID])
			if len(bStops) > 0 {
				cand.stops = bStops
			}
			cand.stopUpdatePoints = stopPts
		}
	}

	urbanSnapBudget := 3
	type snapJob struct {
		cand             *branchCandidate
		allowNetworkSnap bool
	}
	jobs := make([]snapJob, 0, len(branchOrder))
	for _, bk := range branchOrder {
		cand := branchCandidates[bk]
		allow := isTrainStation || cand.vehicleType == models.VehicleTrain
		if !allow && urbanSnapBudget > 0 {
			allow = true
			urbanSnapBudget--
		}
		jobs = append(jobs, snapJob{cand: cand, allowNetworkSnap: allow})
	}

	resolvedRawShapes := make([]*models.StopLineShape, len(jobs))
	var snapWg sync.WaitGroup
	for idxPos, job := range jobs {
		snapWg.Add(1)
		go func(i int, jb snapJob) {
			defer snapWg.Done()
			cand := jb.cand
			lf := loadedByFeedID[cand.feedID]
			var shape []models.CoordPair

			for vid := range cand.vehicleIDs {
				if cached, ok := s.resolvedCache.Get(vid); ok && cached.expiresAt > now && len(cached.data.Shape) >= 2 {
					shape = cached.data.Shape
					if len(cand.stops) == 0 && len(cached.data.AllStops) >= 2 {
						capSt := len(cached.data.AllStops)
						if capSt > 16 {
							capSt = 16
						}
						cand.stops = make([]models.StopLineBranchStop, capSt)
						for si := 0; si < capSt; si++ {
							st := cached.data.AllStops[si]
							term := si == capSt-1
							cand.stops[si] = models.StopLineBranchStop{
								ID:         st.ID,
								Name:       st.Name,
								Lat:        st.Lat,
								Lon:        st.Lon,
								IsTerminus: &term,
							}
						}
					}
					break
				}
			}

			if len(shape) < 2 && cand.shapeID != "" && lf.staticIdx != nil {
				if flat, ok := lf.staticIdx.Shapes[cand.shapeID]; ok {
					shape = unpackFloat32Shape(flat)
				}
			}
			if len(shape) < 2 && len(cand.stopUpdatePoints) >= 2 {
				if cachedShape, okC := s.routeGeometry.GetCachedShape(cand.branchKey); okC && len(cachedShape) >= 2 {
					shape = cachedShape
				} else if jb.allowNetworkSnap && s.allowNetworkGeometry {
					isRail := cand.vehicleType == models.VehicleTrain
					snapTimeout := 650 * time.Millisecond
					maxWp := 14
					if isRail {
						snapTimeout = 900 * time.Millisecond
						maxWp = 12
					}
					sCtx, sCancel := context.WithTimeout(ctx, snapTimeout+200*time.Millisecond)
					snapped := s.routeGeometry.SnapStopsToNetwork(sCtx, cand.branchKey, cand.vehicleType, cand.stopUpdatePoints, SnapOptions{
						AllowSegmentedFallback: boolPtr(false),
						MaxWaypoints:           maxWp,
						Timeout:                snapTimeout,
					})
					sCancel()
					if len(snapped) >= 2 {
						shape = snapped
					} else {
						shape = cloneCoordPairs(cand.stopUpdatePoints)
					}
				} else {
					shape = cloneCoordPairs(cand.stopUpdatePoints)
				}
			}
			if len(shape) < 2 && !cand.fromFallback {
				lCtx, lCancel := context.WithTimeout(ctx, 1000*time.Millisecond)
				shape, _ = s.GetLineShape(lCtx, cand.feedID, cand.line)
				lCancel()
			}
			if len(shape) < 2 {
				return
			}

			if cand.fromFallback && resolvedLat != nil && resolvedLon != nil {
				minDist := math.Inf(1)
				step := len(shape) / 40
				if step < 1 {
					step = 1
				}
				for si := 0; si < len(shape); si += step {
					d := geo.HaversineMeters(*resolvedLat, *resolvedLon, shape[si][0], shape[si][1])
					if d < minDist {
						minDist = d
					}
				}
				maxTol := 1_800.0
				if cand.vehicleType == models.VehicleTrain {
					maxTol = 4_500.0
				}
				if minDist > maxTol {
					return
				}
			}

			vIDs := make([]string, 0, len(cand.vehicleIDs))
			for vid := range cand.vehicleIDs {
				vIDs = append(vIDs, vid)
			}
			sort.Strings(vIDs)
			resolvedRawShapes[i] = &models.StopLineShape{
				Line:        cand.line,
				BranchID:    cand.branchKey,
				Headsign:    cand.headsign,
				VehicleType: cand.vehicleType,
				Shape:       shape,
				Stops:       cand.stops,
				VehicleIDs:  vIDs,
			}
		}(idxPos, job)
	}
	snapWg.Wait()

	dedupedShapesMap := make(map[string]*models.StopLineShape)
	var dedupedShapesOrder []string
	for _, item := range resolvedRawShapes {
		if item == nil || len(item.Shape) < 2 {
			continue
		}
		first := item.Shape[0]
		mid := item.Shape[len(item.Shape)/2]
		last := item.Shape[len(item.Shape)-1]
		geoSig := fmt.Sprintf("%s|%.2f,%.2f>%.2f,%.2f>%.2f,%.2f",
			strings.ToUpper(item.Line), first[0], first[1], mid[0], mid[1], last[0], last[1])
		prev, exists := dedupedShapesMap[geoSig]
		if !exists {
			copyItem := *item
			dedupedShapesMap[geoSig] = &copyItem
			dedupedShapesOrder = append(dedupedShapesOrder, geoSig)
		} else {
			seenV := make(map[string]struct{}, len(prev.VehicleIDs)+len(item.VehicleIDs))
			for _, v := range prev.VehicleIDs {
				seenV[v] = struct{}{}
			}
			for _, v := range item.VehicleIDs {
				if _, ok := seenV[v]; !ok {
					seenV[v] = struct{}{}
					prev.VehicleIDs = append(prev.VehicleIDs, v)
				}
			}
			if len(prev.Stops) == 0 && len(item.Stops) > 0 {
				prev.Stops = item.Stops
			}
		}
	}

	lineShapes := make([]models.StopLineShape, 0, len(dedupedShapesOrder))
	for _, sig := range dedupedShapesOrder {
		lineShapes = append(lineShapes, *dedupedShapesMap[sig])
	}

	cleanDirectionLabel := primaryData.directionLabel
	cleanSiblings := cappedSiblings
	if isTrainStation {
		cleanDirectionLabel = ""
		cleanSiblings = []models.SiblingStopInfo{}
	}
	if cleanSiblings == nil {
		cleanSiblings = []models.SiblingStopInfo{}
	}
	if allLinesList == nil {
		allLinesList = []string{}
	}
	if servingIDs == nil {
		servingIDs = []string{}
	}
	stopNameOut := resolvedName
	if stopNameOut == "" {
		stopNameOut = stopID
	}

	return models.StopArrivalsResponse{
		StopID:            stopID,
		StopCode:          resolvedCode,
		StopName:          stopNameOut,
		Desc:              resolvedDesc,
		FeedID:            resolvedFeedID,
		Lat:               resolvedLat,
		Lon:               resolvedLon,
		DirectionLabel:    cleanDirectionLabel,
		Lines:             allLinesList,
		SiblingStops:      cleanSiblings,
		Arrivals:          slicedArrivals,
		LineShapes:        lineShapes,
		ServingVehicleIDs: servingIDs,
	}
}

func (s *Service) resolveGtfsRouteFromSQLite(
	ctx context.Context,
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
	tuFeed *cachedTripUpdatesFeed,
	feedID string,
	feedCfg *config.TransitFeedConfig,
) models.VehicleRouteDetails {
	var tripID, rawRouteID, rawVID string
	dirID := 0
	var shortUpper string
	if vehicle.Meta != nil {
		tripID = vehicle.Meta.TripID
		rawRouteID = firstNonEmptyStr(vehicle.Meta.RawRouteID, vehicle.Meta.RouteID)
		shortUpper = strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(vehicle.Meta.RouteID, rawRouteID)))
		if vehicle.Meta.DirectionID != nil {
			dirID = *vehicle.Meta.DirectionID
		}
		rawVID = vehicle.Meta.VehicleRawID
	}

	var tuEntry *cachedTripUpdateEntry
	if tuFeed != nil {
		if tripID != "" {
			tuEntry = tuFeed.byTripId[tripID]
		}
		if tuEntry == nil && rawVID != "" {
			tuEntry = tuFeed.byVehicleId[rawVID]
		}
	}
	tuRoute := ""
	if tuEntry != nil {
		tuRoute = tuEntry.routeID
	}

	tCtx, err := s.sqliteStore.GetTripContext(feedID, tripID, rawRouteID, shortUpper, dirID, tuRoute)
	if err != nil || tCtx == nil {
		return buildTrailRoute(vehicle, trail)
	}

	resolvedTripID := tripID
	if resolvedTripID == "" && tuEntry != nil {
		resolvedTripID = tuEntry.tripID
	}
	var staticStops []staticStopTimeEntry
	if resolvedTripID != "" && feedCfg != nil {
		staticStops = s.loadTripStopTimes(ctx, feedCfg, resolvedTripID)
	}

	neededSet := make(map[string]struct{}, len(staticStops)+8)
	for _, st := range staticStops {
		neededSet[st.stopID] = struct{}{}
	}
	if tuEntry != nil {
		for _, stu := range tuEntry.stopUpdates {
			if stu.stopID != "" {
				neededSet[stu.stopID] = struct{}{}
			}
		}
	}
	if vehicle.Meta != nil && vehicle.Meta.StopID != "" {
		neededSet[vehicle.Meta.StopID] = struct{}{}
	}
	neededIDs := make([]string, 0, len(neededSet))
	for id := range neededSet {
		neededIDs = append(neededIDs, id)
	}
	stopsMap, _ := s.sqliteStore.GetStopsByIDs(feedID, neededIDs)
	if stopsMap == nil {
		stopsMap = map[string]gtfspkg.GtfsStopMeta{}
	}

	return s.assembleGtfsRoute(ctx, vehicle, trail, tripID, rawRouteID, tuEntry, tCtx.MatchedExactTrip, tCtx.TripMeta, tCtx.RouteMeta, tCtx.Shape, staticStops, stopsMap, tCtx.AgencyTimezone, feedID)
}

func (s *Service) resolveGtfsRoute(
	ctx context.Context,
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
	idx *gtfspkg.CompactGtfsIndex,
	tuFeed *cachedTripUpdatesFeed,
	feedID string,
	feedCfg *config.TransitFeedConfig,
) models.VehicleRouteDetails {
	var tripID, rawRouteID, rawVID string
	dirID := 0
	shortUpper := ""
	if vehicle.Meta != nil {
		tripID = vehicle.Meta.TripID
		rawRouteID = firstNonEmptyStr(vehicle.Meta.RawRouteID, vehicle.Meta.RouteID)
		shortUpper = strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(vehicle.Meta.RouteID, rawRouteID)))
		if vehicle.Meta.DirectionID != nil {
			dirID = *vehicle.Meta.DirectionID
		}
		rawVID = vehicle.Meta.VehicleRawID
	}
	strippedRouteID := rawRouteID
	if strings.HasSuffix(strippedRouteID, "U") && len(strippedRouteID) > 1 {
		strippedRouteID = strippedRouteID[:len(strippedRouteID)-1]
	}
	strippedShort := shortUpper
	if strings.HasSuffix(strippedShort, "U") && len(strippedShort) > 1 {
		strippedShort = strippedShort[:len(strippedShort)-1]
	}

	var tuEntry *cachedTripUpdateEntry
	if tuFeed != nil {
		if tripID != "" {
			tuEntry = tuFeed.byTripId[tripID]
		}
		if tuEntry == nil && rawVID != "" {
			tuEntry = tuFeed.byVehicleId[rawVID]
		}
	}
	tuRoute := ""
	if tuEntry != nil {
		tuRoute = tuEntry.routeID
	}

	var tripMeta *gtfspkg.GtfsTripMeta
	matchedExactTrip := false
	if tripID != "" {
		if tm, ok := idx.Trips[tripID]; ok {
			tripMeta = &tm
			matchedExactTrip = true
		}
	}
	if tripMeta == nil {
		candidates := []string{
			fmt.Sprintf("%s:%d", rawRouteID, dirID),
			rawRouteID,
			fmt.Sprintf("%s:%d", strippedRouteID, dirID),
			strippedRouteID,
			fmt.Sprintf("%s:%d", tuRoute, dirID),
			tuRoute,
			fmt.Sprintf("sn:%s:%d", shortUpper, dirID),
			"sn:" + shortUpper,
			fmt.Sprintf("sn:%s:%d", strippedShort, dirID),
			"sn:" + strippedShort,
		}
		for _, k := range candidates {
			if k == "" || k == ":0" || k == "sn:" || k == "sn::0" || strings.HasPrefix(k, ":") {
				continue
			}
			if fb, ok := idx.RouteFallbackTrips[k]; ok {
				cp := fb
				tripMeta = &cp
				break
			}
		}
	}

	effectiveRouteID := rawRouteID
	if tripMeta != nil && tripMeta.RouteID != "" {
		effectiveRouteID = tripMeta.RouteID
	} else if tuRoute != "" {
		effectiveRouteID = tuRoute
	}
	var routeMeta *gtfspkg.GtfsRouteMeta
	if effectiveRouteID != "" {
		if rm, ok := idx.Routes[effectiveRouteID]; ok {
			routeMeta = &rm
		}
	}

	var shape []models.CoordPair
	if tripMeta != nil && tripMeta.ShapeID != "" {
		if flat, ok := idx.Shapes[tripMeta.ShapeID]; ok {
			shape = unpackFloat32Shape(flat)
		}
	}

	resolvedTripID := tripID
	if resolvedTripID == "" && tuEntry != nil {
		resolvedTripID = tuEntry.tripID
	}

	var staticStops []staticStopTimeEntry
	if resolvedTripID != "" {
		if cached, ok := s.tripStopTimesCache.Get(feedID + ":" + resolvedTripID); ok {
			staticStops = cached
		} else if feedCfg != nil && feedCfg.StaticGTFSURL != "" && !isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
			staticStops = s.loadTripStopTimes(ctx, feedCfg, resolvedTripID)
		}
	}

	return s.assembleGtfsRoute(ctx, vehicle, trail, tripID, rawRouteID, tuEntry, matchedExactTrip, tripMeta, routeMeta, shape, staticStops, idx.Stops, idx.AgencyTimezone, feedID)
}

func (s *Service) assembleGtfsRoute(
	ctx context.Context,
	vehicle models.VehicleRecord,
	trail []models.CoordPair,
	tripID, rawRouteID string,
	tuEntry *cachedTripUpdateEntry,
	matchedExactTrip bool,
	tripMeta *gtfspkg.GtfsTripMeta,
	routeMeta *gtfspkg.GtfsRouteMeta,
	shape []models.CoordPair,
	staticStops []staticStopTimeEntry,
	stops map[string]gtfspkg.GtfsStopMeta,
	agencyTimezone, feedID string,
) models.VehicleRouteDetails {
	effectiveRouteID := rawRouteID
	if tripMeta != nil && tripMeta.RouteID != "" {
		effectiveRouteID = tripMeta.RouteID
	} else if tuEntry != nil && tuEntry.routeID != "" {
		effectiveRouteID = tuEntry.routeID
	}

	now := time.Now().UnixMilli()
	dayInfo := gtfspkg.GetZonedDayInfo(agencyTimezone, now)

	rtByStopID := make(map[string]cachedTripUpdateStop)
	rtBySeq := make(map[int]cachedTripUpdateStop)
	if tuEntry != nil {
		for _, stu := range tuEntry.stopUpdates {
			if stu.stopID != "" {
				if _, exists := rtByStopID[stu.stopID]; !exists {
					rtByStopID[stu.stopID] = stu
				}
			}
			if stu.sequence != nil {
				if _, exists := rtBySeq[*stu.sequence]; !exists {
					rtBySeq[*stu.sequence] = stu
				}
			}
		}
	}

	allStops := make([]models.RouteStopInfo, 0, len(staticStops))
	if len(staticStops) >= 2 {
		for _, st := range staticStops {
			stopMeta, okS := stops[st.stopID]
			if !okS {
				continue
			}
			rt, hasRT := rtBySeq[st.sequence]
			if !hasRT {
				rt, hasRT = rtByStopID[st.stopID]
			}
			var effDelay *int
			if hasRT && rt.delaySec != nil {
				effDelay = rt.delaySec
			} else if tuEntry != nil {
				effDelay = tuEntry.delaySec
			}
			var realTimeMsPtr *int64
			if hasRT {
				realTimeMsPtr = rt.arrivalTimeMs
			}
			var schedMsPtr *int64
			if st.arrivalSec != nil {
				arrSec := *st.arrivalSec
				baseMid := dayInfo.MidnightEpochMs
				if arrSec >= 86_400 {
					yestDiff := math.Abs(float64(dayInfo.YesterdayMidnightEpochMs + int64(arrSec)*1000 - now))
					todayDiff := math.Abs(float64(dayInfo.MidnightEpochMs + int64(arrSec)*1000 - now))
					if yestDiff < todayDiff {
						baseMid = dayInfo.YesterdayMidnightEpochMs
					}
				}
				v := baseMid + int64(arrSec)*1000
				schedMsPtr = &v
			} else if realTimeMsPtr != nil && effDelay != nil {
				v := *realTimeMsPtr - int64(*effDelay)*1000
				schedMsPtr = &v
			}
			if realTimeMsPtr == nil && effDelay != nil && schedMsPtr != nil {
				v := *schedMsPtr + int64(*effDelay)*1000
				realTimeMsPtr = &v
			}
			arrPtr := realTimeMsPtr
			if arrPtr == nil {
				arrPtr = schedMsPtr
			}
			seqC := st.sequence
			allStops = append(allStops, models.RouteStopInfo{
				ID:              st.stopID,
				Code:            stopMeta.Code,
				Name:            stopMeta.Name,
				Lat:             stopMeta.Lat,
				Lon:             stopMeta.Lon,
				Sequence:        &seqC,
				ArrivalTimeMs:   arrPtr,
				ScheduledTimeMs: schedMsPtr,
				RealTimeMs:      realTimeMsPtr,
				DelaySec:        effDelay,
			})
		}
	} else if tuEntry != nil && len(tuEntry.stopUpdates) > 0 {
		for _, stu := range tuEntry.stopUpdates {
			stopMeta, okS := stops[stu.stopID]
			if !okS {
				continue
			}
			effDelay := stu.delaySec
			if effDelay == nil {
				effDelay = tuEntry.delaySec
			}
			realTimeMsPtr := stu.arrivalTimeMs
			var schedMsPtr *int64
			if realTimeMsPtr != nil && effDelay != nil {
				v := *realTimeMsPtr - int64(*effDelay)*1000
				schedMsPtr = &v
			}
			allStops = append(allStops, models.RouteStopInfo{
				ID:              stu.stopID,
				Code:            stopMeta.Code,
				Name:            stopMeta.Name,
				Lat:             stopMeta.Lat,
				Lon:             stopMeta.Lon,
				Sequence:        stu.sequence,
				ArrivalTimeMs:   realTimeMsPtr,
				ScheduledTimeMs: schedMsPtr,
				RealTimeMs:      realTimeMsPtr,
				DelaySec:        effDelay,
			})
		}
	} else if vehicle.Meta != nil && vehicle.Meta.StopID != "" {
		if singleStop, okS := stops[vehicle.Meta.StopID]; okS {
			allStops = append(allStops, models.RouteStopInfo{
				ID:       vehicle.Meta.StopID,
				Code:     singleStop.Code,
				Name:     singleStop.Name,
				Lat:      singleStop.Lat,
				Lon:      singleStop.Lon,
				Sequence: vehicle.Meta.StopSequence,
				IsNext:   boolPtr(true),
			})
		}
	}

	nextIdx := -1
	if len(allStops) > 0 {
		if vehicle.Meta != nil && vehicle.Meta.StopID != "" {
			for i, st := range allStops {
				if st.ID == vehicle.Meta.StopID {
					nextIdx = i
					break
				}
			}
		}
		if nextIdx == -1 && vehicle.Meta != nil && vehicle.Meta.StopSequence != nil && *vehicle.Meta.StopSequence > 0 {
			for i, st := range allStops {
				if st.Sequence != nil && *st.Sequence >= *vehicle.Meta.StopSequence {
					nextIdx = i
					break
				}
			}
		}
		if nextIdx == -1 && matchedExactTrip {
			for i, st := range allStops {
				if st.ArrivalTimeMs != nil && *st.ArrivalTimeMs >= now-30_000 {
					nextIdx = i
					break
				}
			}
		}
		if nextIdx == -1 {
			bestIdx := 0
			bestDist := math.Inf(1)
			for i, st := range allStops {
				d := geo.HaversineMeters(vehicle.Lat, vehicle.Lon, st.Lat, st.Lon)
				if d < bestDist {
					bestDist = d
					bestIdx = i
				}
			}
			if bestDist > 60 && bestIdx+1 < len(allStops) {
				nextIdx = bestIdx + 1
			} else {
				nextIdx = bestIdx
			}
		}

		hasLiveStopTimes := false
		if tuEntry != nil {
			for _, stu := range tuEntry.stopUpdates {
				if stu.arrivalTimeMs != nil {
					hasLiveStopTimes = true
					break
				}
			}
		}
		lastStopTimeMs := firstNonNilInt64(allStops[len(allStops)-1].RealTimeMs, allStops[len(allStops)-1].ScheduledTimeMs)
		firstStopTimeMs := firstNonNilInt64(allStops[0].RealTimeMs, allStops[0].ScheduledTimeMs)
		anchorIdx := nextIdx
		if anchorIdx < 0 {
			anchorIdx = 0
		}
		anchorMsPtr := firstNonNilInt64(allStops[anchorIdx].ScheduledTimeMs, allStops[anchorIdx].ArrivalTimeMs)

		isStaleFallback := !hasLiveStopTimes && anchorMsPtr != nil &&
			((!matchedExactTrip && math.Abs(float64(*anchorMsPtr-now)) > 12*60_000) ||
				(lastStopTimeMs != nil && *lastStopTimeMs < now-15*60_000) ||
				(firstStopTimeMs != nil && *firstStopTimeMs > now+3*3600_000))

		if isStaleFallback && anchorMsPtr != nil {
			shiftMs := now + 60_000 - *anchorMsPtr
			for i := range allStops {
				if allStops[i].ScheduledTimeMs != nil {
					v := *allStops[i].ScheduledTimeMs + shiftMs
					allStops[i].ScheduledTimeMs = &v
				}
				if allStops[i].RealTimeMs != nil {
					v := *allStops[i].RealTimeMs + shiftMs
					allStops[i].RealTimeMs = &v
				}
				if allStops[i].ArrivalTimeMs != nil {
					v := *allStops[i].ArrivalTimeMs + shiftMs
					allStops[i].ArrivalTimeMs = &v
				}
			}
		}

		for i := range allStops {
			allStops[i].IsPassed = boolPtr(i < nextIdx)
			allStops[i].IsNext = boolPtr(i == nextIdx)
		}
	}

	if s.allowViaggiatreno && vehicle.Type == models.VehicleTrain && len(allStops) > 0 {
		var metaTripID, metaRawVID, metaRouteID string
		if vehicle.Meta != nil {
			metaTripID = vehicle.Meta.TripID
			metaRawVID = vehicle.Meta.VehicleRawID
			metaRouteID = vehicle.Meta.RouteID
		}
		trainNum := extractRailTrainNumber(vehicle.Callsign, tripID, metaTripID, metaRawVID, vehicle.ID, effectiveRouteID, metaRouteID)
		if trainNum != "" {
			vtCtx, vtCancel := context.WithTimeout(ctx, 1200*time.Millisecond)
			vtStatus := s.viaggiatreno.GetTrainStatusByNumber(vtCtx, trainNum, allStops[0].Name)
			vtCancel()
			if vtStatus != nil && len(vtStatus.Stops) > 0 {
				mergeVTStopsIntoRouteStops(allStops, vtStatus.Stops)
			}
		}
	}

	var livePos *models.CoordPair
	if geo.IsFinite(vehicle.Lat) && geo.IsFinite(vehicle.Lon) {
		lp := models.CoordPair{vehicle.Lat, vehicle.Lon}
		livePos = &lp
	}
	routeKey := firstNonEmptyStr(effectiveRouteID, tripID, vehicle.ID)
	shape = s.resolveDetailedNetworkShape(ctx, shape, vehicle.Type, feedID, routeKey, allStops, nextIdx, livePos)

	var nextStop *models.RouteStopInfo
	if nextIdx >= 0 && nextIdx < len(allStops) {
		ns := allStops[nextIdx]
		nextStop = &ns
	}
	var delaySec *int
	if nextStop != nil && nextStop.DelaySec != nil {
		delaySec = nextStop.DelaySec
	} else if tuEntry != nil {
		delaySec = tuEntry.delaySec
	}
	backfillStopTimes(allStops, delaySec)
	if nextIdx >= 0 && nextIdx < len(allStops) {
		ns := allStops[nextIdx]
		nextStop = &ns
	}

	var previousStops, upcomingStops []models.RouteStopInfo
	if nextIdx > 0 {
		previousStops = append([]models.RouteStopInfo(nil), allStops[:nextIdx]...)
	} else {
		previousStops = []models.RouteStopInfo{}
	}
	if nextIdx >= 0 {
		upcomingStops = append([]models.RouteStopInfo(nil), allStops[nextIdx:]...)
	} else {
		upcomingStops = []models.RouteStopInfo{}
	}

	destination := ""
	if tripMeta != nil {
		destination = strings.TrimSpace(tripMeta.Headsign)
	}
	if destination == "" && len(allStops) > 0 {
		destination = allStops[len(allStops)-1].Name
	}
	if destination == "" && routeMeta != nil && routeMeta.LongName != "" {
		parts := reSplitArrowDash.Split(routeMeta.LongName, -1)
		var nonEmpty []string
		for _, p := range parts {
			if t := strings.TrimSpace(p); t != "" {
				nonEmpty = append(nonEmpty, t)
			}
		}
		if len(nonEmpty) > 1 {
			destination = nonEmpty[len(nonEmpty)-1]
		} else {
			destination = routeMeta.LongName
		}
	}

	routeShort := ""
	if routeMeta != nil && routeMeta.ShortName != "" {
		routeShort = routeMeta.ShortName
	} else if vehicle.Meta != nil {
		routeShort = vehicle.Meta.RouteID
	}
	routeLong := ""
	if routeMeta != nil {
		routeLong = routeMeta.LongName
	}
	if shape == nil {
		shape = []models.CoordPair{}
	}
	if trail == nil {
		trail = []models.CoordPair{}
	}
	src := "trail"
	if len(shape) > 0 || len(allStops) > 0 || destination != "" {
		src = "gtfs"
	}

	return models.VehicleRouteDetails{
		VehicleID:      vehicle.ID,
		RouteShortName: routeShort,
		RouteLongName:  routeLong,
		Destination:    destination,
		NextStop:       nextStop,
		PreviousStops:  previousStops,
		UpcomingStops:  upcomingStops,
		AllStops:       allStops,
		Shape:          shape,
		Trail:          trail,
		DelaySec:       delaySec,
		IsCancelled:    boolPtrIfTrue(tuEntry != nil && tuEntry.isCancelled),
		Source:         src,
	}
}

func (s *Service) resolveDetailedNetworkShape(
	ctx context.Context,
	baseShape []models.CoordPair,
	vehicleType models.VehicleType,
	feedID, routeKey string,
	allStops []models.RouteStopInfo,
	nextIdx int,
	livePos *models.CoordPair,
) []models.CoordPair {
	if vehicleType != models.VehicleBus && vehicleType != models.VehicleTram && vehicleType != models.VehicleTrain {
		return baseShape
	}
	if !s.allowNetworkGeometry {
		return baseShape
	}

	maxGapMeters := 450.0
	if vehicleType == models.VehicleTrain {
		maxGapMeters = 950.0
	}
	if HasCoarseShapeSegments(baseShape, maxGapMeters) {
		var rawWaypoints []models.CoordPair
		if len(allStops) >= 2 {
			rawWaypoints = make([]models.CoordPair, len(allStops))
			for i, st := range allStops {
				rawWaypoints[i] = models.CoordPair{st.Lat, st.Lon}
			}
		} else {
			rawWaypoints = cloneCoordPairs(baseShape)
		}
		if len(rawWaypoints) < 2 {
			return baseShape
		}

		waypoints := rawWaypoints
		liveGridKey := ""
		if livePos != nil && vehicleType == models.VehicleBus && len(allStops) >= 2 && nextIdx >= 0 && nextIdx < len(rawWaypoints) {
			_, distM := FindClosestCoordIndex(livePos[0], livePos[1], rawWaypoints)
			if distM > 150 {
				waypoints = make([]models.CoordPair, 0, len(rawWaypoints)+1)
				waypoints = append(waypoints, rawWaypoints[:nextIdx]...)
				waypoints = append(waypoints, *livePos)
				waypoints = append(waypoints, rawWaypoints[nextIdx:]...)
				liveGridKey = fmt.Sprintf(":div:%.2f,%.2f:%d", livePos[0], livePos[1], nextIdx)
			}
		}

		firstID := fmt.Sprintf("%.3f,%.3f", rawWaypoints[0][0], rawWaypoints[0][1])
		lastID := fmt.Sprintf("%.3f,%.3f", rawWaypoints[len(rawWaypoints)-1][0], rawWaypoints[len(rawWaypoints)-1][1])
		if len(allStops) > 0 {
			firstID = allStops[0].ID
			lastID = allStops[len(allStops)-1].ID
		}
		geomKey := fmt.Sprintf("%s:%s:%s:%s%s", feedID, routeKey, firstID, lastID, liveGridKey)
		maxWp := 25
		snapTO := 1100 * time.Millisecond
		if vehicleType == models.VehicleTrain {
			maxWp = 10
			snapTO = 1000 * time.Millisecond
		}
		snapped := s.routeGeometry.SnapStopsToNetwork(ctx, geomKey, vehicleType, waypoints, SnapOptions{
			MaxWaypoints: maxWp,
			Timeout:      snapTO,
		})
		if len(snapped) >= 2 && (len(baseShape) < 2 || !HasCoarseShapeSegments(snapped, maxGapMeters)) {
			return snapped
		}
		if len(baseShape) >= 2 {
			return baseShape
		}
		return snapped
	}

	if livePos != nil && vehicleType == models.VehicleBus && len(baseShape) >= 2 && nextIdx >= 0 && nextIdx < len(allStops) {
		_, offDist := FindClosestCoordIndex(livePos[0], livePos[1], baseShape)
		if offDist > 220 && offDist < 25_000 {
			targetStop := allStops[nextIdx]
			bridgeKey := fmt.Sprintf("rejoin:%s:%s:%.3f,%.3f:%s", feedID, routeKey, livePos[0], livePos[1], targetStop.ID)
			bridge := s.routeGeometry.SnapStopsToNetwork(ctx, bridgeKey, models.VehicleBus, []models.CoordPair{
				*livePos,
				{targetStop.Lat, targetStop.Lon},
			}, SnapOptions{
				AllowSegmentedFallback: boolPtr(false),
				MaxWaypoints:           4,
				Timeout:                1100 * time.Millisecond,
			})
			if len(bridge) > 2 {
				joinIdx, _ := FindClosestCoordIndex(targetStop.Lat, targetStop.Lon, baseShape)
				if joinIdx >= 0 && joinIdx < len(baseShape)-1 {
					combined := make([]models.CoordPair, 0, len(bridge)+len(baseShape)-joinIdx-1)
					combined = append(combined, bridge...)
					combined = append(combined, baseShape[joinIdx+1:]...)
					return combined
				}
			}
		}
	}

	return baseShape
}

// ----------------------------------------------------------------------------
// GTFS Static, SQLite, StopTimes & GTFS-RT TripUpdates loaders
// ----------------------------------------------------------------------------

func (s *Service) backgroundWarmStaticIndex(feedCfg *config.TransitFeedConfig) {
	if feedCfg == nil || feedCfg.StaticGTFSURL == "" || isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
		return
	}
	if s.staticCache.Has(feedCfg.ID) {
		return
	}
	if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedCfg.ID, feedCfg.StaticGTFSURL) {
		return
	}
	s.flightMu.Lock()
	_, inFlight := s.inFlightStatic[feedCfg.ID]
	s.flightMu.Unlock()
	if inFlight {
		return
	}
	go func() {
		bgCtx, cancel := context.WithTimeout(context.Background(), 45*time.Second)
		defer cancel()
		_, _ = s.loadStaticIndex(bgCtx, feedCfg)
	}()
}

func (s *Service) loadStaticIndexWithTimeout(ctx context.Context, cfg *config.TransitFeedConfig, timeout time.Duration) (*gtfspkg.CompactGtfsIndex, bool) {
	if cfg == nil {
		return nil, false
	}
	if cached, ok := s.staticCache.Get(cfg.ID); ok && cached != nil {
		if time.Now().UnixMilli()-cached.CreatedAt < s.staticTTL.Milliseconds() {
			return cached, false
		}
	}
	if cfg.StaticGTFSURL == "" || isPlaceholderLocalURL(cfg.StaticGTFSURL) {
		return nil, false
	}
	type res struct {
		idx *gtfspkg.CompactGtfsIndex
	}
	ch := make(chan res, 1)
	go func() {
		idx, _ := s.loadStaticIndex(ctx, cfg)
		ch <- res{idx: idx}
	}()
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case out := <-ch:
		return out.idx, false
	case <-timer.C:
		return nil, true
	case <-ctx.Done():
		return nil, false
	}
}

func (s *Service) loadStaticIndex(ctx context.Context, feedCfg *config.TransitFeedConfig) (*gtfspkg.CompactGtfsIndex, error) {
	if feedCfg == nil {
		return nil, nil
	}
	if cached, ok := s.staticCache.Get(feedCfg.ID); ok && cached != nil {
		if time.Now().UnixMilli()-cached.CreatedAt < s.staticTTL.Milliseconds() {
			return cached, nil
		}
	}
	if feedCfg.StaticGTFSURL == "" || isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
		return nil, nil
	}

	s.flightMu.Lock()
	if fl, ok := s.inFlightStatic[feedCfg.ID]; ok {
		s.flightMu.Unlock()
		select {
		case <-fl.done:
			return fl.idx, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	fl := &staticFlight{done: make(chan struct{})}
	s.inFlightStatic[feedCfg.ID] = fl
	s.flightMu.Unlock()

	var built *gtfspkg.CompactGtfsIndex
	defer func() {
		fl.idx = built
		close(fl.done)
		s.flightMu.Lock()
		delete(s.inFlightStatic, feedCfg.ID)
		s.flightMu.Unlock()
	}()

	if s.zipBuildSem != nil {
		select {
		case s.zipBuildSem <- struct{}{}:
			defer func() { <-s.zipBuildSem }()
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}

	files, err := s.zipLoader.FetchSelectiveZipEntries(ctx, feedCfg.StaticGTFSURL, gtfspkg.StaticGTFSFiles, feedCfg.Headers, 45*time.Second)
	if err != nil {
		log.Printf("[RouteService] Impossibile caricare GTFS statico (%s): %v", feedCfg.ID, err)
		return nil, err
	}
	if len(files) == 0 {
		return nil, nil
	}

	built = gtfspkg.BuildCompactGtfsIndex(files)
	s.mu.RLock()
	overrides := s.stopTypeOverrides[feedCfg.ID]
	s.mu.RUnlock()
	if len(overrides) > 0 {
		applyStopTypeOverridesToIndex(built, overrides)
	}
	s.staticCache.Set(feedCfg.ID, built)

	if s.sqliteStore != nil && s.sqliteStore.Enabled() && len(built.Stops) > 0 && len(built.Trips) > 0 && !s.sqliteStore.HasDatabase(feedCfg.ID, feedCfg.StaticGTFSURL) {
		go func(id string, c *config.TransitFeedConfig, idxCopy *gtfspkg.CompactGtfsIndex) {
			bgCtx := context.Background()
			if saveErr := s.sqliteStore.SaveCompactIndex(bgCtx, id, c.StaticGTFSURL, idxCopy, false); saveErr == nil {
				_, _ = s.sqliteStore.EnsureStopTimesIndexed(bgCtx, id, c.StaticGTFSURL, c.Headers, false)
			}
		}(feedCfg.ID, feedCfg, built)
	}

	if built.HasMetroRoutes && len(built.MetroStopIDs) == 0 && !isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
		doneCh := make(chan struct{})
		go func() {
			s.populateMetroStopsFromGtfs(ctx, feedCfg, built)
			close(doneCh)
		}()
		t := time.NewTimer(600 * time.Millisecond)
		select {
		case <-doneCh:
			t.Stop()
		case <-t.C:
		case <-ctx.Done():
			t.Stop()
		}
	}

	return built, nil
}

func (s *Service) populateMetroStopsFromGtfs(ctx context.Context, feedCfg *config.TransitFeedConfig, index *gtfspkg.CompactGtfsIndex) {
	if feedCfg == nil || feedCfg.StaticGTFSURL == "" || len(index.MetroStopIDs) > 0 {
		return
	}
	s.flightMu.Lock()
	if fl, ok := s.inFlightMetroStops[feedCfg.ID]; ok {
		s.flightMu.Unlock()
		select {
		case <-fl.done:
		case <-ctx.Done():
		}
		return
	}
	fl := &metroStopsFlight{done: make(chan struct{})}
	s.inFlightMetroStops[feedCfg.ID] = fl
	s.flightMu.Unlock()

	defer func() {
		close(fl.done)
		s.flightMu.Lock()
		delete(s.inFlightMetroStops, feedCfg.ID)
		s.flightMu.Unlock()
	}()

	metroRouteIDs := make(map[string]struct{})
	for rid, meta := range index.Routes {
		if meta.RouteType != nil && (*meta.RouteType == 1 || *meta.RouteType == 401 || *meta.RouteType == 402) {
			metroRouteIDs[rid] = struct{}{}
		}
	}
	if len(metroRouteIDs) == 0 {
		return
	}

	metroTripIDs := make(map[string]struct{})
	for tid, tm := range index.Trips {
		if _, ok := metroRouteIDs[tm.RouteID]; ok {
			metroTripIDs[tid] = struct{}{}
		}
	}
	if len(metroTripIDs) == 0 {
		return
	}

	metroStops := make(map[string]struct{})
	tripCol, stopCol := -1, -1
	_ = s.zipLoader.StreamZipEntryLines(ctx, feedCfg.StaticGTFSURL, "stop_times.txt", feedCfg.Headers, 18*time.Second, false, func(line string, lineIdx int) bool {
		if lineIdx == 0 {
			cleaned := strings.TrimPrefix(line, "\uFEFF")
			hdrs := gtfspkg.ParseCSVLine(cleaned)
			for idx, h := range hdrs {
				switch strings.TrimSpace(h) {
				case "trip_id":
					tripCol = idx
				case "stop_id":
					stopCol = idx
				}
			}
			return tripCol >= 0 && stopCol >= 0
		}
		cols := gtfspkg.ParseCSVLine(line)
		if tripCol >= len(cols) || stopCol >= len(cols) {
			return true
		}
		tid := strings.TrimSpace(cols[tripCol])
		if _, ok := metroTripIDs[tid]; !ok {
			return true
		}
		sid := strings.TrimSpace(cols[stopCol])
		if sid == "" {
			return true
		}
		metroStops[sid] = struct{}{}
		if sm, okS := index.Stops[sid]; okS && sm.ParentStation != "" {
			metroStops[sm.ParentStation] = struct{}{}
		}
		return true
	})

	if len(metroStops) > 0 {
		index.MetroStopIDs = metroStops
	}
}

func (s *Service) loadTripStopTimes(ctx context.Context, feedCfg *config.TransitFeedConfig, tripID string) []staticStopTimeEntry {
	if feedCfg == nil || tripID == "" {
		return nil
	}
	cacheKey := feedCfg.ID + ":" + tripID
	if cached, ok := s.tripStopTimesCache.Get(cacheKey); ok {
		return cached
	}

	s.mu.RLock()
	tripProv := s.scheduledTripProviders[feedCfg.ID]
	s.mu.RUnlock()
	if tripProv != nil {
		if synth := tripProv(tripID); len(synth) > 0 {
			converted := convertWorkerStopTimes(synth)
			s.tripStopTimesCache.Set(cacheKey, converted)
			return converted
		}
	}

	if feedCfg.StaticGTFSURL == "" {
		return nil
	}

	s.flightMu.Lock()
	if fl, ok := s.inFlightStopTimes[cacheKey]; ok {
		s.flightMu.Unlock()
		select {
		case <-fl.done:
			return fl.rows
		case <-ctx.Done():
			return nil
		}
	}
	fl := &stopTimesFlight{done: make(chan struct{})}
	s.inFlightStopTimes[cacheKey] = fl
	s.flightMu.Unlock()

	var rows []staticStopTimeEntry
	defer func() {
		fl.rows = rows
		close(fl.done)
		s.flightMu.Lock()
		delete(s.inFlightStopTimes, cacheKey)
		s.flightMu.Unlock()
	}()

	if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedCfg.ID, feedCfg.StaticGTFSURL) {
		sqlRows, err := s.sqliteStore.GetTripStopTimes(feedCfg.ID, tripID)
		if errors.Is(err, gtfspkg.ErrStopTimesNotReady) {
			idxCtx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
			okIdx, _ := s.sqliteStore.EnsureStopTimesIndexed(idxCtx, feedCfg.ID, feedCfg.StaticGTFSURL, feedCfg.Headers, false)
			cancel()
			if okIdx {
				sqlRows, err = s.sqliteStore.GetTripStopTimes(feedCfg.ID, tripID)
			} else {
				return nil
			}
		}
		if err == nil && len(sqlRows) > 0 {
			rows = convertSqliteStopTimes(sqlRows)
			s.tripStopTimesCache.Set(cacheKey, rows)
			return rows
		}
		if err == nil {
			return nil
		}
	}

	if isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
		return nil
	}

	tripCol, stopCol, seqCol, arrCol, depCol := -1, -1, -1, -1, -1
	seenTarget := false
	prevSampleTrip := ""
	sameTripPairs, diffTripPairs := 0, 0

	_ = s.zipLoader.StreamZipEntryLines(ctx, feedCfg.StaticGTFSURL, "stop_times.txt", feedCfg.Headers, 18*time.Second, false, func(line string, lineIdx int) bool {
		if lineIdx == 0 {
			cleaned := strings.TrimPrefix(line, "\uFEFF")
			hdrs := gtfspkg.ParseCSVLine(cleaned)
			for idx, h := range hdrs {
				switch strings.TrimSpace(h) {
				case "trip_id":
					tripCol = idx
				case "stop_id":
					stopCol = idx
				case "stop_sequence":
					seqCol = idx
				case "arrival_time":
					arrCol = idx
				case "departure_time":
					depCol = idx
				}
			}
			return tripCol >= 0 && stopCol >= 0
		}
		if lineIdx <= 300 {
			sc := gtfspkg.ParseCSVLine(line)
			if tripCol < len(sc) {
				st := strings.TrimSpace(sc[tripCol])
				if prevSampleTrip != "" {
					if st == prevSampleTrip {
						sameTripPairs++
					} else {
						diffTripPairs++
					}
				}
				prevSampleTrip = st
			}
		}
		isGroupedByTrip := lineIdx > 250 && sameTripPairs > diffTripPairs
		if !strings.Contains(line, tripID) {
			return !(seenTarget && isGroupedByTrip)
		}
		cols := gtfspkg.ParseCSVLine(line)
		if tripCol >= len(cols) || strings.TrimSpace(cols[tripCol]) != tripID {
			return !(seenTarget && isGroupedByTrip)
		}
		seenTarget = true
		if stopCol >= len(cols) {
			return true
		}
		sid := strings.TrimSpace(cols[stopCol])
		if sid == "" {
			return true
		}
		seq := len(rows) + 1
		if seqCol >= 0 && seqCol < len(cols) {
			if n, err := strconv.Atoi(strings.TrimSpace(cols[seqCol])); err == nil {
				seq = n
			}
		}
		var rawTime string
		if arrCol >= 0 && arrCol < len(cols) {
			rawTime = strings.TrimSpace(cols[arrCol])
		}
		if rawTime == "" && depCol >= 0 && depCol < len(cols) {
			rawTime = strings.TrimSpace(cols[depCol])
		}
		var arrSecPtr *int
		if rawTime != "" {
			if sec, ok := gtfspkg.ParseGtfsClockToSec(rawTime); ok {
				arrSecPtr = &sec
			}
		}
		rows = append(rows, staticStopTimeEntry{stopID: sid, sequence: seq, arrivalSec: arrSecPtr})
		return true
	})

	sort.SliceStable(rows, func(i, j int) bool { return rows[i].sequence < rows[j].sequence })
	if len(rows) > 0 {
		s.tripStopTimesCache.Set(cacheKey, rows)
	}
	return rows
}

func (s *Service) loadBatchTripStopTimes(ctx context.Context, feedCfg *config.TransitFeedConfig, tripIDs map[string]struct{}) map[string][]staticStopTimeEntry {
	result := make(map[string][]staticStopTimeEntry, len(tripIDs))
	if feedCfg == nil || len(tripIDs) == 0 {
		return result
	}

	s.mu.RLock()
	tripProv := s.scheduledTripProviders[feedCfg.ID]
	s.mu.RUnlock()

	missing := make(map[string]struct{})
	var inflightWait []*stopTimesFlight
	var inflightTripIDs []string

	for tid := range tripIDs {
		cacheKey := feedCfg.ID + ":" + tid
		if cached, ok := s.tripStopTimesCache.Get(cacheKey); ok {
			result[tid] = cached
			continue
		}
		if tripProv != nil {
			if synth := tripProv(tid); len(synth) > 0 {
				conv := convertWorkerStopTimes(synth)
				s.tripStopTimesCache.Set(cacheKey, conv)
				result[tid] = conv
				continue
			}
		}
		s.flightMu.Lock()
		fl := s.inFlightStopTimes[cacheKey]
		s.flightMu.Unlock()
		if fl != nil {
			inflightWait = append(inflightWait, fl)
			inflightTripIDs = append(inflightTripIDs, tid)
		} else {
			missing[tid] = struct{}{}
		}
	}

	for i, fl := range inflightWait {
		select {
		case <-fl.done:
			if len(fl.rows) > 0 {
				result[inflightTripIDs[i]] = fl.rows
			}
		case <-ctx.Done():
		}
	}

	if len(missing) == 0 || feedCfg.StaticGTFSURL == "" {
		return result
	}

	if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedCfg.ID, feedCfg.StaticGTFSURL) {
		for tid := range missing {
			sqlRows, err := s.sqliteStore.GetTripStopTimes(feedCfg.ID, tid)
			if errors.Is(err, gtfspkg.ErrStopTimesNotReady) {
				idxCtx, cancel := context.WithTimeout(ctx, 1800*time.Millisecond)
				okIdx, _ := s.sqliteStore.EnsureStopTimesIndexed(idxCtx, feedCfg.ID, feedCfg.StaticGTFSURL, feedCfg.Headers, false)
				cancel()
				if !okIdx {
					return result
				}
				sqlRows, err = s.sqliteStore.GetTripStopTimes(feedCfg.ID, tid)
			}
			if err == nil && len(sqlRows) > 0 {
				conv := convertSqliteStopTimes(sqlRows)
				s.tripStopTimesCache.Set(feedCfg.ID+":"+tid, conv)
				result[tid] = conv
			}
		}
		return result
	}

	if isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
		return result
	}

	if len(missing) == 1 {
		for onlyTid := range missing {
			rows := s.loadTripStopTimes(ctx, feedCfg, onlyTid)
			if len(rows) > 0 {
				result[onlyTid] = rows
			}
		}
		return result
	}

	missingArr := make([]string, 0, len(missing))
	for tid := range missing {
		missingArr = append(missingArr, tid)
	}
	rowsByTrip := make(map[string][]staticStopTimeEntry, len(missing))
	tripCol, stopCol, seqCol, arrCol, depCol := -1, -1, -1, -1, -1

	_ = s.zipLoader.StreamZipEntryLines(ctx, feedCfg.StaticGTFSURL, "stop_times.txt", feedCfg.Headers, 18*time.Second, false, func(line string, lineIdx int) bool {
		if lineIdx == 0 {
			cleaned := strings.TrimPrefix(line, "\uFEFF")
			hdrs := gtfspkg.ParseCSVLine(cleaned)
			for idx, h := range hdrs {
				switch strings.TrimSpace(h) {
				case "trip_id":
					tripCol = idx
				case "stop_id":
					stopCol = idx
				case "stop_sequence":
					seqCol = idx
				case "arrival_time":
					arrCol = idx
				case "departure_time":
					depCol = idx
				}
			}
			return tripCol >= 0 && stopCol >= 0
		}
		maybeHit := false
		for _, m := range missingArr {
			if strings.Contains(line, m) {
				maybeHit = true
				break
			}
		}
		if !maybeHit {
			return true
		}
		cols := gtfspkg.ParseCSVLine(line)
		if tripCol >= len(cols) || stopCol >= len(cols) {
			return true
		}
		tid := strings.TrimSpace(cols[tripCol])
		if _, wanted := missing[tid]; !wanted {
			return true
		}
		sid := strings.TrimSpace(cols[stopCol])
		if sid == "" {
			return true
		}
		seq := len(rowsByTrip[tid]) + 1
		if seqCol >= 0 && seqCol < len(cols) {
			if n, err := strconv.Atoi(strings.TrimSpace(cols[seqCol])); err == nil {
				seq = n
			}
		}
		var rawTime string
		if arrCol >= 0 && arrCol < len(cols) {
			rawTime = strings.TrimSpace(cols[arrCol])
		}
		if rawTime == "" && depCol >= 0 && depCol < len(cols) {
			rawTime = strings.TrimSpace(cols[depCol])
		}
		var arrSecPtr *int
		if rawTime != "" {
			if sec, ok := gtfspkg.ParseGtfsClockToSec(rawTime); ok {
				arrSecPtr = &sec
			}
		}
		rowsByTrip[tid] = append(rowsByTrip[tid], staticStopTimeEntry{
			stopID:     sid,
			sequence:   seq,
			arrivalSec: arrSecPtr,
		})
		return true
	})

	for tid, rows := range rowsByTrip {
		sort.SliceStable(rows, func(i, j int) bool { return rows[i].sequence < rows[j].sequence })
		if len(rows) > 0 {
			s.tripStopTimesCache.Set(feedCfg.ID+":"+tid, rows)
			result[tid] = rows
		}
	}
	return result
}

func (s *Service) hasCachedStopSchedules(feedID string, stopIDs map[string]struct{}) bool {
	now := time.Now().UnixMilli()
	for sid := range stopIDs {
		if cached, ok := s.stopScheduleCache.Peek(feedID + ":" + sid); ok && now-cached.createdAt < s.staticTTL.Milliseconds() {
			return true
		}
	}
	return false
}

func (s *Service) hasAnyCachedStopSchedule(feedID string, stopIDs map[string]struct{}) bool {
	return s.hasCachedStopSchedules(feedID, stopIDs)
}

func (s *Service) loadStaticStopTimesForStops(
	ctx context.Context,
	feedCfg *config.TransitFeedConfig,
	stopIDs map[string]struct{},
) map[string]map[string]staticStopArrivalEntry {
	result := make(map[string]map[string]staticStopArrivalEntry, len(stopIDs))
	if feedCfg == nil || len(stopIDs) == 0 {
		return result
	}

	now := time.Now().UnixMilli()
	var missing []string
	for sid := range stopIDs {
		key := feedCfg.ID + ":" + sid
		if cached, ok := s.stopScheduleCache.Get(key); ok && now-cached.createdAt < s.staticTTL.Milliseconds() {
			result[sid] = cached.byTrip
		} else {
			missing = append(missing, sid)
		}
	}
	if len(missing) == 0 {
		return result
	}
	if feedCfg.StaticGTFSURL == "" {
		return result
	}

	sort.Strings(missing)
	flightKey := feedCfg.ID + ":" + strings.Join(missing, ",")

	s.flightMu.Lock()
	if fl, ok := s.inFlightStopSched[flightKey]; ok {
		s.flightMu.Unlock()
		select {
		case <-fl.done:
			for sid, m := range fl.data {
				result[sid] = m
			}
			return result
		case <-ctx.Done():
			return result
		}
	}
	fl := &stopScheduleFlight{done: make(chan struct{})}
	s.inFlightStopSched[flightKey] = fl
	s.flightMu.Unlock()

	fetched := make(map[string]map[string]staticStopArrivalEntry, len(missing))
	for _, sid := range missing {
		fetched[sid] = make(map[string]staticStopArrivalEntry)
	}

	defer func() {
		fl.data = fetched
		close(fl.done)
		s.flightMu.Lock()
		delete(s.inFlightStopSched, flightKey)
		s.flightMu.Unlock()
	}()

	if s.sqliteStore != nil && s.sqliteStore.Enabled() && s.sqliteStore.HasDatabase(feedCfg.ID, feedCfg.StaticGTFSURL) {
		sqlArrivals, err := s.sqliteStore.GetStopsArrivals(feedCfg.ID, missing)
		if errors.Is(err, gtfspkg.ErrStopTimesNotReady) {
			idxCtx, cancel := context.WithTimeout(ctx, 2200*time.Millisecond)
			okIdx, _ := s.sqliteStore.EnsureStopTimesIndexed(idxCtx, feedCfg.ID, feedCfg.StaticGTFSURL, feedCfg.Headers, false)
			cancel()
			if okIdx {
				sqlArrivals, err = s.sqliteStore.GetStopsArrivals(feedCfg.ID, missing)
			} else {
				return result
			}
		}
		if err == nil && sqlArrivals != nil {
			nowSave := time.Now().UnixMilli()
			for sid, byTrip := range sqlArrivals {
				conv := make(map[string]staticStopArrivalEntry, len(byTrip))
				for tid, row := range byTrip {
					seqCopy := row.Sequence
					conv[tid] = staticStopArrivalEntry{sec: row.Sec, seq: &seqCopy}
				}
				fetched[sid] = conv
				s.stopScheduleCache.Set(feedCfg.ID+":"+sid, cachedStopSchedule{
					createdAt: nowSave,
					byTrip:    conv,
				})
			}
			for sid, m := range fetched {
				result[sid] = m
			}
			return result
		}
	}

	if isPlaceholderLocalURL(feedCfg.StaticGTFSURL) {
		return result
	}

	tripCol, stopCol, arrCol, depCol, seqCol := -1, -1, -1, -1, -1
	_ = s.zipLoader.StreamZipEntryLines(ctx, feedCfg.StaticGTFSURL, "stop_times.txt", feedCfg.Headers, 8*time.Second, false, func(line string, lineIdx int) bool {
		if lineIdx == 0 {
			cleaned := strings.TrimPrefix(line, "\uFEFF")
			hdrs := gtfspkg.ParseCSVLine(cleaned)
			for idx, h := range hdrs {
				switch strings.TrimSpace(h) {
				case "trip_id":
					tripCol = idx
				case "stop_id":
					stopCol = idx
				case "arrival_time":
					arrCol = idx
				case "departure_time":
					depCol = idx
				case "stop_sequence":
					seqCol = idx
				}
			}
			return tripCol >= 0 && stopCol >= 0
		}
		maybeHit := false
		for _, sid := range missing {
			if strings.Contains(line, sid) {
				maybeHit = true
				break
			}
		}
		if !maybeHit {
			return true
		}
		cols := gtfspkg.ParseCSVLine(line)
		if stopCol >= len(cols) || tripCol >= len(cols) {
			return true
		}
		sid := strings.TrimSpace(cols[stopCol])
		m, okM := fetched[sid]
		if !okM {
			return true
		}
		tid := strings.TrimSpace(cols[tripCol])
		if tid == "" {
			return true
		}
		if _, exists := m[tid]; exists {
			return true
		}
		var rawTime string
		if arrCol >= 0 && arrCol < len(cols) {
			rawTime = strings.TrimSpace(cols[arrCol])
		}
		if rawTime == "" && depCol >= 0 && depCol < len(cols) {
			rawTime = strings.TrimSpace(cols[depCol])
		}
		if rawTime == "" {
			return true
		}
		sec, okSec := gtfspkg.ParseGtfsClockToSec(rawTime)
		if !okSec {
			return true
		}
		var seqPtr *int
		if seqCol >= 0 && seqCol < len(cols) {
			if n, err := strconv.Atoi(strings.TrimSpace(cols[seqCol])); err == nil {
				seqPtr = &n
			}
		}
		m[tid] = staticStopArrivalEntry{sec: sec, seq: seqPtr}
		return true
	})

	nowSave := time.Now().UnixMilli()
	for sid, byTrip := range fetched {
		s.stopScheduleCache.Set(feedCfg.ID+":"+sid, cachedStopSchedule{
			createdAt: nowSave,
			byTrip:    byTrip,
		})
		result[sid] = byTrip
	}
	return result
}

func (s *Service) loadTripUpdatesWithTimeout(ctx context.Context, cfg *config.TransitFeedConfig, timeout time.Duration) *cachedTripUpdatesFeed {
	if cfg == nil {
		return nil
	}
	existing, hasExisting := s.tripUpdatesCache.Get(cfg.ID)
	now := time.Now().UnixMilli()
	if hasExisting && existing != nil && now-existing.fetchedAt < tripUpdatesTTL.Milliseconds() {
		return existing
	}
	if cfg.TripUpdatesURL == "" {
		return existing
	}

	ch := make(chan *cachedTripUpdatesFeed, 1)
	go func() {
		tu, _ := s.loadTripUpdates(ctx, cfg)
		ch <- tu
	}()
	t := time.NewTimer(timeout)
	defer t.Stop()
	select {
	case out := <-ch:
		return out
	case <-t.C:
		return existing
	case <-ctx.Done():
		return existing
	}
}

func (s *Service) loadTripUpdates(ctx context.Context, feedCfg *config.TransitFeedConfig) (*cachedTripUpdatesFeed, error) {
	if feedCfg == nil {
		return nil, nil
	}
	existing, hasExisting := s.tripUpdatesCache.Get(feedCfg.ID)
	now := time.Now().UnixMilli()
	if hasExisting && existing != nil && now-existing.fetchedAt < tripUpdatesTTL.Milliseconds() {
		return existing, nil
	}
	if feedCfg.TripUpdatesURL == "" || isPlaceholderLocalURL(feedCfg.TripUpdatesURL) {
		return existing, nil
	}

	s.flightMu.Lock()
	fl, inFlight := s.inFlightTU[feedCfg.ID]
	if !inFlight {
		fl = &tripUpdatesFlight{done: make(chan struct{})}
		s.inFlightTU[feedCfg.ID] = fl
		s.flightMu.Unlock()

		go func() {
			defer func() {
				close(fl.done)
				s.flightMu.Lock()
				delete(s.inFlightTU, feedCfg.ID)
				s.flightMu.Unlock()
			}()
			reqCtx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			defer cancel()
			req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, feedCfg.TripUpdatesURL, nil)
			if err != nil {
				fl.feed = existing
				return
			}
			for k, v := range parsers.BuildHeadersForURL(feedCfg.TripUpdatesURL, feedCfg.Headers, parsers.DefaultAcceptProtobuf) {
				req.Header.Set(k, v)
			}
			resp, err := s.httpClient.Do(req)
			if err != nil {
				fl.feed = existing
				return
			}
			body, readErr := io.ReadAll(io.LimitReader(resp.Body, maxTripUpdateBodyBytes))
			_ = resp.Body.Close()
			if resp.StatusCode < 200 || resp.StatusCode >= 300 || readErr != nil {
				fl.feed = existing
				return
			}
			var decoded gtfs.FeedMessage
			if uErr := proto.Unmarshal(body, &decoded); uErr != nil {
				fl.feed = existing
				return
			}
			feedData := parseTripUpdatesFeedMessage(&decoded)
			s.tripUpdatesCache.Set(feedCfg.ID, feedData)
			fl.feed = feedData
		}()
	} else {
		s.flightMu.Unlock()
	}

	// Stale-while-revalidate: return cached feed < 120s immediately while background refresh runs
	if hasExisting && existing != nil && now-existing.fetchedAt < tripUpdatesSWRMaxAge.Milliseconds() {
		return existing, nil
	}

	select {
	case <-fl.done:
		return fl.feed, nil
	case <-ctx.Done():
		return existing, ctx.Err()
	}
}

func parseTripUpdatesFeedMessage(msg *gtfs.FeedMessage) *cachedTripUpdatesFeed {
	byTripID := make(map[string]*cachedTripUpdateEntry)
	byVehicleID := make(map[string]*cachedTripUpdateEntry)
	byStopID := make(map[string][]tripUpdateStopMatch)

	for _, entity := range msg.GetEntity() {
		tu := entity.GetTripUpdate()
		if tu == nil {
			continue
		}
		var stopUpdates []cachedTripUpdateStop
		var propagatedDelay *int
		if tu.Delay != nil && *tu.Delay != 0 {
			d := int(*tu.Delay)
			propagatedDelay = &d
		}

		for _, stu := range tu.GetStopTimeUpdate() {
			sid := stu.GetStopId()
			if sid == "" && stu.StopSequence == nil {
				continue
			}
			var timeSecPtr *int64
			if stu.Arrival != nil && stu.Arrival.Time != nil {
				v := *stu.Arrival.Time
				timeSecPtr = &v
			} else if stu.Departure != nil && stu.Departure.Time != nil {
				v := *stu.Departure.Time
				timeSecPtr = &v
			}
			var explicitDelay *int
			if stu.Arrival != nil && stu.Arrival.Delay != nil {
				d := int(*stu.Arrival.Delay)
				explicitDelay = &d
			} else if stu.Departure != nil && stu.Departure.Delay != nil {
				d := int(*stu.Departure.Delay)
				explicitDelay = &d
			}
			if explicitDelay != nil {
				propagatedDelay = explicitDelay
			}
			effDelay := explicitDelay
			if effDelay == nil {
				effDelay = propagatedDelay
			}
			var seqPtr *int
			if stu.StopSequence != nil {
				sq := int(*stu.StopSequence)
				seqPtr = &sq
			}
			var arrMsPtr *int64
			if timeSecPtr != nil && *timeSecPtr != 0 {
				ms := *timeSecPtr * 1000
				arrMsPtr = &ms
			}
			isSkipped := stu.ScheduleRelationship != nil && *stu.ScheduleRelationship == gtfs.TripUpdate_StopTimeUpdate_SKIPPED
			stopUpdates = append(stopUpdates, cachedTripUpdateStop{
				stopID:        sid,
				sequence:      seqPtr,
				arrivalTimeMs: arrMsPtr,
				delaySec:      effDelay,
				isSkipped:     isSkipped,
			})
		}

		var entryDelay *int
		if tu.Delay != nil && *tu.Delay != 0 {
			d := int(*tu.Delay)
			entryDelay = &d
		} else if propagatedDelay != nil {
			entryDelay = propagatedDelay
		} else if tu.Delay != nil {
			d := int(*tu.Delay)
			entryDelay = &d
		}

		tripDesc := tu.GetTrip()
		tripID := tripDesc.GetTripId()
		routeID := tripDesc.GetRouteId()
		isCancelled := tripDesc != nil && tripDesc.ScheduleRelationship != nil &&
			*tripDesc.ScheduleRelationship == gtfs.TripDescriptor_CANCELED

		entry := &cachedTripUpdateEntry{
			tripID:      tripID,
			routeID:     routeID,
			isCancelled: isCancelled,
			stopUpdates: stopUpdates,
			delaySec:    entryDelay,
		}
		if tripID != "" {
			byTripID[tripID] = entry
		}
		if vid := tu.GetVehicle().GetId(); vid != "" {
			byVehicleID[vid] = entry
		}
		for idx, su := range stopUpdates {
			if su.stopID == "" {
				continue
			}
			byStopID[su.stopID] = append(byStopID[su.stopID], tripUpdateStopMatch{
				entry:   entry,
				stopIdx: idx,
			})
		}
	}

	return &cachedTripUpdatesFeed{
		byTripId:    byTripID,
		byVehicleId: byVehicleID,
		byStopId:    byStopID,
		fetchedAt:   time.Now().UnixMilli(),
	}
}

// ----------------------------------------------------------------------------
// Exported & Internal Helpers (Deduplication, Access Time, Normalization)
// ----------------------------------------------------------------------------

// DeduplicateStationArrivals merges duplicate departures/arrivals at stations across overlapping feeds.
func DeduplicateStationArrivals(arrivals []models.StopArrivalInfo, isTrainStation bool) []models.StopArrivalInfo {
	out := make([]models.StopArrivalInfo, 0, len(arrivals))
	type keyHit struct {
		idx            int
		allowMergeDest bool
	}
	keyToIdx := make(map[string]keyHit, len(arrivals)*2)

	for _, rawItem := range arrivals {
		item := rawItem
		isRail := item.VehicleType == models.VehicleTrain || isTrainStation
		if isRail {
			item.Destination = cleanRailHeadsign(item.Line, item.Destination)
		}
		tMs := firstNonNilInt64(item.ScheduledTimeMs, item.RealTimeMs)
		var schedMinPtr *int64
		if tMs != nil {
			m := int64(math.Round(float64(*tMs) / 60_000.0))
			schedMinPtr = &m
		}
		mov := item.Movement
		if mov == "" {
			mov = "departure"
		}
		lineKey := strings.ToUpper(strings.TrimSpace(item.Line))
		endpointRaw := item.Destination
		if mov == "arrival" {
			endpointRaw = firstNonEmptyStr(item.Origin, item.Destination)
		}
		normEnd := normalizeStopName(endpointRaw)
		normPlat := strings.ReplaceAll(strings.ToLower(strings.TrimSpace(item.PlatformLabel)), " ", "")
		trainNum := ""
		if isRail {
			trainNum = extractRailTrainNumber(item.TripID, item.VehicleID, item.Line)
		}

		type candKey struct {
			key            string
			allowMergeDest bool
		}
		var candKeys []candKey
		if isRail && trainNum != "" {
			candKeys = append(candKeys, candKey{
				key:            fmt.Sprintf("num|%s|%s|%s", mov, item.VehicleType, trainNum),
				allowMergeDest: false,
			})
		}
		if schedMinPtr != nil {
			if normEnd != "" {
				candKeys = append(candKeys, candKey{
					key:            fmt.Sprintf("exact|%s|%s|%s|%d|%s", mov, item.VehicleType, lineKey, *schedMinPtr, normEnd),
					allowMergeDest: false,
				})
			}
			if isRail && normPlat != "" {
				candKeys = append(candKeys, candKey{
					key:            fmt.Sprintf("plat|%s|%s|%s|%d|%s", mov, item.VehicleType, lineKey, *schedMinPtr, normPlat),
					allowMergeDest: true,
				})
			}
		}

		var matched *keyHit
		for _, ck := range candKeys {
			if hit, ok := keyToIdx[ck.key]; ok {
				h := hit
				h.allowMergeDest = hit.allowMergeDest || ck.allowMergeDest
				matched = &h
				break
			}
		}

		if matched != nil {
			out[matched.idx] = mergeBoardEntryPair(out[matched.idx], item, matched.allowMergeDest)
			for _, ck := range candKeys {
				if _, exists := keyToIdx[ck.key]; !exists {
					keyToIdx[ck.key] = keyHit{idx: matched.idx, allowMergeDest: ck.allowMergeDest}
				}
			}
		} else {
			newIdx := len(out)
			out = append(out, item)
			for _, ck := range candKeys {
				keyToIdx[ck.key] = keyHit{idx: newIdx, allowMergeDest: ck.allowMergeDest}
			}
		}
	}
	return out
}

func scoreBoardEntry(a models.StopArrivalInfo) int {
	s := 0
	if a.DelaySec != nil && math.Abs(float64(*a.DelaySec)) >= 30 {
		s += 6
	}
	if a.ConfirmedPlatform != "" {
		s += 4
	}
	if a.VehicleID != "" {
		s += 4
	}
	if a.PlatformLabel != "" {
		s += 3
	}
	if a.IsLive != nil && *a.IsLive {
		s += 2
	}
	if a.DelaySec != nil {
		s += 2
	}
	if a.Origin != "" {
		s++
	}
	if a.Destination != "" {
		s++
	}
	return s
}

func mergeBoardEntryPair(existing, incoming models.StopArrivalInfo, combineDestinations bool) models.StopArrivalInfo {
	primary, secondary := existing, incoming
	if scoreBoardEntry(incoming) > scoreBoardEntry(existing) {
		primary, secondary = incoming, existing
	}
	rawDest := firstNonEmptyStr(primary.Destination, secondary.Destination)
	if combineDestinations {
		rawDest = mergeArrivalDestinationLabels(existing.Destination, incoming.Destination)
	}
	mergedDest := cleanRailHeadsign(primary.Line, rawDest)
	mergedOrigin := mergeArrivalDestinationLabels(existing.Origin, incoming.Origin)

	var isPlatConf *bool
	if primary.IsPlatformConfirmed != nil {
		isPlatConf = primary.IsPlatformConfirmed
	} else {
		isPlatConf = secondary.IsPlatformConfirmed
	}
	var atPlat *bool
	if primary.AtPlatform != nil {
		atPlat = primary.AtPlatform
	} else {
		atPlat = secondary.AtPlatform
	}
	isCanc := (primary.IsCancelled != nil && *primary.IsCancelled) || (secondary.IsCancelled != nil && *secondary.IsCancelled)
	isLive := (primary.IsLive != nil && *primary.IsLive) || (secondary.IsLive != nil && *secondary.IsLive)
	isPassed := (primary.IsPassed != nil && *primary.IsPassed) && (secondary.IsPassed != nil && *secondary.IsPassed)

	out := primary
	out.TripID = firstNonEmptyStr(primary.TripID, secondary.TripID)
	out.VehicleID = firstNonEmptyStr(primary.VehicleID, secondary.VehicleID)
	out.PlatformLabel = firstNonEmptyStr(primary.PlatformLabel, secondary.PlatformLabel)
	out.ScheduledPlatform = firstNonEmptyStr(primary.ScheduledPlatform, secondary.ScheduledPlatform)
	out.ConfirmedPlatform = firstNonEmptyStr(primary.ConfirmedPlatform, secondary.ConfirmedPlatform)
	out.IsPlatformConfirmed = isPlatConf
	out.AtPlatform = atPlat
	out.Destination = mergedDest
	out.Origin = mergedOrigin
	out.ScheduledTimeMs = firstNonNilInt64(primary.ScheduledTimeMs, secondary.ScheduledTimeMs)
	out.RealTimeMs = firstNonNilInt64(primary.RealTimeMs, secondary.RealTimeMs)
	out.DelaySec = firstNonNilInt(primary.DelaySec, secondary.DelaySec)
	out.IsCancelled = boolPtrIfTrue(isCanc)
	out.IsLive = boolPtr(isLive)
	out.IsPassed = boolPtr(isPassed)
	out.Movement = firstNonEmptyStr(primary.Movement, secondary.Movement)
	return out
}

func mergeArrivalDestinationLabels(a, b string) string {
	cleanA := strings.TrimSpace(a)
	cleanB := strings.TrimSpace(b)
	if cleanA == "" {
		return cleanB
	}
	if cleanB == "" {
		return cleanA
	}
	normA := normalizeStopName(cleanA)
	normB := normalizeStopName(cleanB)
	if normA == normB || strings.Contains(normA, normB) {
		return cleanA
	}
	if strings.Contains(normB, normA) {
		return cleanB
	}
	seen := make(map[string]struct{})
	var parts []string
	for _, src := range []string{cleanA, cleanB} {
		for _, tok := range strings.Split(src, "/") {
			t := strings.TrimSpace(tok)
			if t == "" {
				continue
			}
			if _, ok := seen[t]; !ok {
				seen[t] = struct{}{}
				parts = append(parts, t)
			}
		}
	}
	if len(parts) > 2 {
		return cleanA
	}
	combined := strings.Join(parts, " / ")
	if len(combined) <= 42 {
		return combined
	}
	return cleanA
}

func cleanRailHeadsign(line, headsign string) string {
	trimmed := strings.TrimSpace(headsign)
	if trimmed == "" {
		return ""
	}
	parts := strings.Fields(line)
	if len(parts) > 0 && reRailCategoryOnly.MatchString(parts[0]) && strings.Contains(trimmed, "/") {
		for _, seg := range strings.Split(trimmed, "/") {
			if s := strings.TrimSpace(seg); s != "" {
				return s
			}
		}
	}
	return trimmed
}

// IsMajorRailStation reports whether stopName/stopID represents a major railway interchange hub.
func IsMajorRailStation(stopName string, idx *gtfspkg.CompactGtfsIndex, stopID string) bool {
	if reMajorRailHub.MatchString(stopName) {
		return true
	}
	if idx != nil && stopID != "" {
		parent := stopID
		if sm, ok := idx.Stops[stopID]; ok && sm.ParentStation != "" {
			parent = sm.ParentStation
		}
		if entrances := idx.StationEntrances[parent]; len(entrances) >= 3 {
			return true
		}
	}
	return false
}

// EstimateStationEndpointAccess estimates indoor street-to-platform walk time using GTFS Pathways or calibrated rail/metro heuristics.
func EstimateStationEndpointAccess(
	idx *gtfspkg.CompactGtfsIndex,
	stopID, stopName string,
	vehicleType models.VehicleType,
	externalLat, externalLon float64,
	direction, platformLabel string,
) PlatformAccessEstimate {
	if pw := gtfspkg.ComputeStationAccessPathway(idx, stopID, externalLat, externalLon, direction); pw != nil && pw.DurationSec > 0 {
		mins := int(math.Round(float64(pw.DurationSec) / 60.0))
		if mins < 1 {
			mins = 1
		}
		return PlatformAccessEstimate{
			ExtraDurationSec: pw.DurationSec,
			ExtraDistanceM:   pw.DistanceMeters,
			Source:           "gtfs_pathways",
			Note:             fmt.Sprintf("Accesso banchina ~%d min (GTFS Pathways)", mins),
		}
	}
	if vehicleType == models.VehicleMetro {
		return PlatformAccessEstimate{
			ExtraDurationSec: 75,
			ExtraDistanceM:   45,
			Source:           "station_heuristic",
			Note:             "Incluso ~1 min ingresso banchina metro",
		}
	}
	if vehicleType == models.VehicleTrain {
		platStr := platformLabel
		if platStr == "" && idx != nil {
			platStr = idx.Stops[stopID].PlatformCode
		}
		track := parseTrackNumber(platStr)
		if IsMajorRailStation(stopName, idx, stopID) {
			sec := 95
			if track != nil {
				add := (*track - 1) * 7
				if add < 0 {
					add = 0
				}
				if add > 130 {
					add = 130
				}
				sec = 80 + add
			}
			mins := int(math.Round(float64(sec) / 60.0))
			if mins < 1 {
				mins = 1
			}
			note := fmt.Sprintf("Inclusi ~%d min atrio-binario", mins)
			if track != nil {
				note = fmt.Sprintf("Inclusi ~%d min accesso Bin. %d", mins, *track)
			}
			return PlatformAccessEstimate{
				ExtraDurationSec: sec,
				ExtraDistanceM:   int(math.Round(float64(sec) * 1.1)),
				Source:           "station_heuristic",
				Note:             note,
			}
		}
		return PlatformAccessEstimate{
			ExtraDurationSec: 30,
			ExtraDistanceM:   25,
			Source:           "station_heuristic",
		}
	}
	return PlatformAccessEstimate{Source: "none"}
}

// EstimateTransferPlatformAccess estimates indoor concourse/subpass transfer time between two stops or rail tracks.
func EstimateTransferPlatformAccess(
	fromIdx, toIdx *gtfspkg.CompactGtfsIndex,
	fromStopID, toStopID, fromName, toName string,
	fromLat, fromLon, toLat, toLon float64,
	fromType, toType models.VehicleType,
	sameFeed bool,
	fromPlatformLabel, toPlatformLabel string,
) PlatformAccessEstimate {
	if sameFeed && fromIdx != nil && len(fromIdx.Pathways) > 0 && fromStopID != toStopID {
		if pw := gtfspkg.ComputeGtfsPathwayTime(fromIdx, fromStopID, toStopID); pw != nil && pw.DurationSec > 0 {
			mins := int(math.Round(float64(pw.DurationSec) / 60.0))
			if mins < 1 {
				mins = 1
			}
			return PlatformAccessEstimate{
				ExtraDurationSec: pw.DurationSec,
				ExtraDistanceM:   pw.DistanceMeters,
				Source:           "gtfs_pathways",
				Note:             fmt.Sprintf("Cambio interno ~%d min (GTFS Pathways)", mins),
			}
		}
	}

	if fromType == models.VehicleTrain && toType == models.VehicleTrain {
		pA := fromPlatformLabel
		if pA == "" && fromIdx != nil {
			pA = fromIdx.Stops[fromStopID].PlatformCode
		}
		pB := toPlatformLabel
		if pB == "" && toIdx != nil {
			pB = toIdx.Stops[toStopID].PlatformCode
		}
		trackA := parseTrackNumber(pA)
		trackB := parseTrackNumber(pB)
		if trackA != nil && trackB != nil {
			sec := 20
			note := "Stesso binario"
			if *trackA != *trackB {
				diff := *trackA - *trackB
				if diff < 0 {
					diff = -diff
				}
				add := diff * 10
				if add > 175 {
					add = 175
				}
				sec = 65 + add
				mins := int(math.Round(float64(sec) / 60.0))
				if mins < 1 {
					mins = 1
				}
				note = fmt.Sprintf("Sottopasso Bin. %d → %d (~%d min)", *trackA, *trackB, mins)
			}
			return PlatformAccessEstimate{
				ExtraDurationSec: sec,
				ExtraDistanceM:   int(math.Round(float64(sec) * 1.15)),
				Source:           "station_heuristic",
				Note:             note,
			}
		}
		major := IsMajorRailStation(fromName, fromIdx, fromStopID) || IsMajorRailStation(toName, toIdx, toStopID)
		sec := 75
		note := "Cambio binario"
		if major {
			sec = 280
			note = fmt.Sprintf("Cambio binario in grande stazione (~%d min)", int(math.Round(float64(sec)/60.0)))
		}
		return PlatformAccessEstimate{
			ExtraDurationSec: sec,
			ExtraDistanceM:   int(math.Round(float64(sec) * 1.1)),
			Source:           "station_heuristic",
			Note:             note,
		}
	}

	exitAcc := EstimateStationEndpointAccess(fromIdx, fromStopID, fromName, fromType, toLat, toLon, "exit", fromPlatformLabel)
	entryAcc := EstimateStationEndpointAccess(toIdx, toStopID, toName, toType, fromLat, fromLon, "entry", toPlatformLabel)
	extraDur := exitAcc.ExtraDurationSec + entryAcc.ExtraDurationSec
	extraDist := exitAcc.ExtraDistanceM + entryAcc.ExtraDistanceM
	if extraDur <= 0 {
		return PlatformAccessEstimate{Source: "none"}
	}
	src := "station_heuristic"
	if exitAcc.Source == "gtfs_pathways" || entryAcc.Source == "gtfs_pathways" {
		src = "gtfs_pathways"
	}
	var notes []string
	if exitAcc.Note != "" {
		notes = append(notes, exitAcc.Note)
	}
	if entryAcc.Note != "" {
		notes = append(notes, entryAcc.Note)
	}
	return PlatformAccessEstimate{
		ExtraDurationSec: extraDur,
		ExtraDistanceM:   extraDist,
		Source:           src,
		Note:             strings.Join(notes, " · "),
	}
}

func parseTrackNumber(platformLabel string) *int {
	m := reTrackNum.FindStringSubmatch(platformLabel)
	if len(m) < 2 {
		return nil
	}
	n, err := strconv.Atoi(m[1])
	if err != nil || n < 1 || n > 40 {
		return nil
	}
	return &n
}

func normalizeStopName(name string) string {
	return geo.NormalizeStopName(strings.NewReplacer("’", "", "'", "", "`", "").Replace(name))
}

func normalizeBasePlaceName(name string) string {
	cleaned := rePlaceCodePrefix.ReplaceAllString(name, "")
	cleaned = reHashNumPrefix.ReplaceAllString(cleaned, "")
	cleaned = reTrailingDirBin.ReplaceAllString(cleaned, "")
	return normalizeStopName(cleaned)
}

func normalizeMetroBaseName(name string) string {
	n := normalizeStopName(name)
	n = reMetroBasePrefix.ReplaceAllString(n, "")
	n = reMetroBaseSuffix.ReplaceAllString(n, "")
	return strings.TrimSpace(n)
}

func expandItalianStopQuery(normQ string) string {
	s := rePza.ReplaceAllString(normQ, "piazza")
	s = reCso.ReplaceAllString(s, "corso")
	s = reVle.ReplaceAllString(s, "viale")
	s = reLgo.ReplaceAllString(s, "largo")
	s = rePta.ReplaceAllString(s, "porta")
	s = reStaz.ReplaceAllString(s, "stazione")
	s = reSan.ReplaceAllString(s, "san")
	return strings.TrimSpace(reMultiSpace.ReplaceAllString(s, " "))
}

func bigramDiceSimilarity(a, b string) float64 {
	ra, rb := []rune(a), []rune(b)
	if len(ra) < 2 || len(rb) < 2 {
		return 0
	}
	aBigrams := make(map[string]int, len(ra)-1)
	for i := 0; i < len(ra)-1; i++ {
		bg := string(ra[i : i+2])
		aBigrams[bg]++
	}
	intersection := 0
	for i := 0; i < len(rb)-1; i++ {
		bg := string(rb[i : i+2])
		if cnt := aBigrams[bg]; cnt > 0 {
			intersection++
			aBigrams[bg] = cnt - 1
		}
	}
	return float64(2*intersection) / float64(len(ra)+len(rb)-2)
}

func extractRailTrainNumber(candidates ...string) string {
	for _, raw := range candidates {
		if raw == "" {
			continue
		}
		if m := reSNCFTrainNum.FindStringSubmatch(raw); len(m) > 1 {
			return m[1]
		}
		if m := reHyphenTrainNum.FindStringSubmatch(raw); len(m) > 1 {
			return m[1]
		}
		runs := reDigitsRun.FindAllString(raw, -1)
		var matches []string
		for _, r := range runs {
			if len(r) >= 3 && len(r) <= 5 {
				matches = append(matches, r)
			}
		}
		if len(matches) > 0 {
			for _, m := range matches {
				if !strings.HasPrefix(m, "0") {
					return m
				}
			}
			return matches[0]
		}
	}
	return ""
}

func matchViaggiatrenoHint(hints map[string]ViaggiatrenoTrainHint, candidates ...string) (ViaggiatrenoTrainHint, bool) {
	for _, raw := range candidates {
		if raw == "" {
			continue
		}
		if m := reHyphenTrainNum.FindStringSubmatch(raw); len(m) > 1 {
			if h, ok := hints[m[1]]; ok {
				return h, true
			}
		}
		for _, r := range reDigitsRun.FindAllString(raw, -1) {
			if len(r) >= 2 && len(r) <= 5 {
				if h, ok := hints[r]; ok {
					return h, true
				}
			}
		}
	}
	return ViaggiatrenoTrainHint{}, false
}

func mergeVTStopsIntoRouteStops(allStops []models.RouteStopInfo, vtStops []ViaggiatrenoStopStatus) {
	vtByNorm := make(map[string]ViaggiatrenoStopStatus, len(vtStops))
	for _, vs := range vtStops {
		vtByNorm[normalizeStopName(vs.Name)] = vs
	}
	for i := range allStops {
		st := &allStops[i]
		ns := normalizeStopName(st.Name)
		hit, ok := vtByNorm[ns]
		if !ok && len(ns) >= 4 {
			for k, v := range vtByNorm {
				if strings.HasPrefix(k, ns+" ") || strings.HasPrefix(ns, k+" ") {
					hit = v
					ok = true
					break
				}
			}
		}
		if !ok {
			continue
		}
		if hit.DelaySec != nil {
			d := *hit.DelaySec
			st.DelaySec = &d
		}
		if hit.RealTimeMs != nil {
			rt := *hit.RealTimeMs
			st.RealTimeMs = &rt
			st.ArrivalTimeMs = &rt
		}
		if hit.ScheduledTimeMs != nil && st.ScheduledTimeMs == nil {
			sc := *hit.ScheduledTimeMs
			st.ScheduledTimeMs = &sc
		}
		if hit.ConfirmedPlatform != "" {
			st.ConfirmedPlatform = hit.ConfirmedPlatform
			st.PlatformLabel = hit.ConfirmedPlatform
			st.IsPlatformConfirmed = boolPtr(true)
		}
		if hit.ScheduledPlatform != "" {
			st.ScheduledPlatform = hit.ScheduledPlatform
			if st.ConfirmedPlatform == "" {
				st.PlatformLabel = hit.ScheduledPlatform
				st.IsPlatformConfirmed = boolPtr(false)
			}
		} else if hit.Platform != "" {
			st.PlatformLabel = formatViaggiatrenoPlatform(hit.Platform)
			st.IsPlatformConfirmed = boolPtr(hit.IsPlatformConfirmed)
		}
	}
}

func backfillStopTimes(stops []models.RouteStopInfo, fallbackDelaySec *int) {
	for i := range stops {
		st := &stops[i]
		delay := st.DelaySec
		if delay == nil {
			delay = fallbackDelaySec
		}
		offsetMs := int64(0)
		if delay != nil {
			offsetMs = int64(*delay) * 1000
		}
		baseMs := firstNonNilInt64(st.RealTimeMs, st.ScheduledTimeMs, st.ArrivalTimeMs)
		if baseMs == nil {
			continue
		}
		if st.ScheduledTimeMs == nil {
			if st.RealTimeMs != nil {
				v := *st.RealTimeMs - offsetMs
				st.ScheduledTimeMs = &v
			} else {
				v := *baseMs
				st.ScheduledTimeMs = &v
			}
		}
		if st.RealTimeMs == nil {
			v := *st.ScheduledTimeMs + offsetMs
			st.RealTimeMs = &v
		}
		if st.ArrivalTimeMs == nil {
			if st.RealTimeMs != nil {
				v := *st.RealTimeMs
				st.ArrivalTimeMs = &v
			} else {
				v := *st.ScheduledTimeMs
				st.ArrivalTimeMs = &v
			}
		}
	}
}

func buildTrailRoute(vehicle models.VehicleRecord, trail []models.CoordPair) models.VehicleRouteDetails {
	forwardDist := 2_000.0
	switch vehicle.Type {
	case models.VehicleAircraft:
		forwardDist = 45_000.0
	case models.VehicleShip:
		forwardDist = 8_000.0
	}
	projected := []models.CoordPair{}
	if vehicle.Speed > 0.5 {
		projected = []models.CoordPair{
			{vehicle.Lat, vehicle.Lon},
			ProjectPoint(vehicle.Lat, vehicle.Lon, vehicle.Heading, forwardDist*0.5),
			ProjectPoint(vehicle.Lat, vehicle.Lon, vehicle.Heading, forwardDist),
		}
	}
	var routeShort, dest string
	if vehicle.Meta != nil {
		routeShort = vehicle.Meta.RouteID
		dest = vehicle.Meta.Destination
		if dest == "" && vehicle.Meta.Origin != "" {
			dest = "Origine: " + vehicle.Meta.Origin
		}
	}
	if trail == nil {
		trail = []models.CoordPair{}
	}
	return models.VehicleRouteDetails{
		VehicleID:      vehicle.ID,
		RouteShortName: routeShort,
		Destination:    dest,
		PreviousStops:  []models.RouteStopInfo{},
		UpcomingStops:  []models.RouteStopInfo{},
		AllStops:       []models.RouteStopInfo{},
		Shape:          []models.CoordPair{},
		Trail:          trail,
		ProjectedPath:  projected,
		Source:         "trail",
	}
}

func estimateWalkMetrics(fromLat, fromLon, toLat, toLon float64) (airMeters, distanceMeters, durationSec int) {
	airM := geo.HaversineMeters(fromLat, fromLon, toLat, toLon)
	if airM < 18 {
		return int(math.Round(airM)), 0, 0
	}
	distM := int(math.Round(airM * 1.24))
	dur := int(math.Round(float64(distM)/1.22)) + 15
	if dur < 45 {
		dur = 45
	}
	return int(math.Round(airM)), distM, dur
}

func classifyLiveTimingStatus(delaySec *int, isCancelled bool) string {
	if isCancelled {
		return "cancelled"
	}
	if delaySec != nil {
		if *delaySec >= 45 {
			return "delayed"
		}
		if *delaySec <= -45 {
			return "early"
		}
	}
	return "on_time"
}

func formatRomeClock(epochMs int64) string {
	loc, err := time.LoadLocation("Europe/Rome")
	if err != nil {
		loc = time.FixedZone("UTC+1", 3600)
	}
	return time.UnixMilli(epochMs).In(loc).Format("15:04")
}

func localMidnightEpochMs(epochMs int64) int64 {
	t := time.UnixMilli(epochMs)
	mid := time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, t.Location())
	return mid.UnixMilli()
}

func classifyRouteMeta(cfg *config.TransitFeedConfig, rawShort, longName string, routeType *int) (string, models.VehicleType) {
	var fallback models.VehicleType
	if cfg != nil {
		fallback = cfg.DefaultType
	}
	return classifyRouteMetaWithFallback(cfg, rawShort, longName, routeType, fallback)
}

func classifyRouteMetaWithFallback(cfg *config.TransitFeedConfig, rawShort, longName string, routeType *int, fallback models.VehicleType) (string, models.VehicleType) {
	if cfg != nil && cfg.Classifier != nil {
		res := cfg.Classifier.Classify(rawShort, longName, routeType)
		line := firstNonEmptyStr(res.CleanRoute, rawShort)
		vt := res.Type
		if routeType != nil && (*routeType == 1 || *routeType == 401 || *routeType == 402) {
			vt = models.VehicleMetro
		}
		if vt == "" {
			vt = fallback
		}
		return line, vt
	}
	if mapped, ok := config.MapGTFSRouteType(routeType); ok {
		return rawShort, mapped
	}
	if fallback != "" {
		return rawShort, fallback
	}
	if cfg != nil && cfg.DefaultType != "" {
		return rawShort, cfg.DefaultType
	}
	return rawShort, models.VehicleBus
}

func findFallbackTripForRoute(idx *gtfspkg.CompactGtfsIndex, routeID, targetUpper string) (gtfspkg.GtfsTripMeta, bool) {
	if idx == nil {
		return gtfspkg.GtfsTripMeta{}, false
	}
	var keys []string
	if routeID != "" {
		keys = append(keys, routeID+":0", routeID+":1", routeID)
	}
	if targetUpper != "" {
		keys = append(keys, "sn:"+targetUpper+":0", "sn:"+targetUpper+":1", "sn:"+targetUpper)
	}
	for _, k := range keys {
		if tm, ok := idx.RouteFallbackTrips[k]; ok {
			return tm, true
		}
	}
	return gtfspkg.GtfsTripMeta{}, false
}

func unpackFloat32Shape(flat []float32) []models.CoordPair {
	n := len(flat) / 2
	if n == 0 {
		return nil
	}
	out := make([]models.CoordPair, n)
	for i := 0; i < n; i++ {
		out[i] = models.CoordPair{float64(flat[i*2]), float64(flat[i*2+1])}
	}
	return out
}

func convertWorkerStopTimes(in []workers.ScheduledTripStopTime) []staticStopTimeEntry {
	out := make([]staticStopTimeEntry, len(in))
	for i, s := range in {
		out[i] = staticStopTimeEntry{
			stopID:     s.StopID,
			sequence:   s.Sequence,
			arrivalSec: s.ArrivalSec,
		}
	}
	return out
}

func convertSqliteStopTimes(in []gtfspkg.SqliteStopTimeRow) []staticStopTimeEntry {
	out := make([]staticStopTimeEntry, len(in))
	for i, s := range in {
		out[i] = staticStopTimeEntry{
			stopID:     s.StopID,
			sequence:   s.Sequence,
			arrivalSec: s.ArrivalSec,
		}
	}
	return out
}

func canonicalStationBaseID(stopID string) string {
	return reStationSuffix.ReplaceAllString(stopID, "")
}

func isIntercityCoachFeed(feedID string, cfg *config.TransitFeedConfig) bool {
	if reIntercityCoach.MatchString(feedID) {
		return true
	}
	return cfg != nil && reIntercityCoach.MatchString(cfg.Operator)
}

func isPlaceholderLocalURL(rawURL string) bool {
	return strings.HasPrefix(rawURL, "http://localhost")
}

func vehicleFeedSource(v models.VehicleRecord) string {
	if v.Meta != nil && v.Meta.Source != "" {
		return v.Meta.Source
	}
	if idx := strings.IndexByte(v.ID, ':'); idx > 0 {
		return v.ID[:idx]
	}
	return v.ID
}

func vehicleLineKey(v models.VehicleRecord) string {
	if v.Meta != nil && v.Meta.RouteID != "" {
		return v.Meta.RouteID
	}
	return v.Callsign
}

func fallbackCenterForFeed(cfg *config.TransitFeedConfig) (float64, float64) {
	if cfg != nil && cfg.CoverageBBox != nil {
		return (cfg.CoverageBBox.MinLat + cfg.CoverageBBox.MaxLat) / 2.0,
			(cfg.CoverageBBox.MinLon + cfg.CoverageBBox.MaxLon) / 2.0
	}
	return 45.06, 7.68
}

func pickLongestToken(tokens []string) string {
	best := ""
	for _, t := range tokens {
		if len(t) > len(best) {
			best = t
		}
	}
	return best
}

func effectiveArrivalMs(a models.StopArrivalInfo) int64 {
	if a.RealTimeMs != nil {
		return *a.RealTimeMs
	}
	if a.ScheduledTimeMs != nil {
		return *a.ScheduledTimeMs
	}
	return 0
}

func sortArrivalsChronological(arr []models.StopArrivalInfo) {
	sort.SliceStable(arr, func(i, j int) bool {
		ai, aj := arr[i], arr[j]
		pi, pj := 0, 0
		if ai.IsPassed != nil && *ai.IsPassed {
			pi = 1
		}
		if aj.IsPassed != nil && *aj.IsPassed {
			pj = 1
		}
		if pi != pj {
			return pi < pj
		}
		ti := int64(math.MaxInt64)
		if p := firstNonNilInt64(ai.RealTimeMs, ai.ScheduledTimeMs); p != nil {
			ti = *p
		}
		tj := int64(math.MaxInt64)
		if p := firstNonNilInt64(aj.RealTimeMs, aj.ScheduledTimeMs); p != nil {
			tj = *p
		}
		return ti < tj
	})
}

func naturalLineLess(a, b string) bool {
	na, errA := strconv.Atoi(strings.TrimSpace(a))
	nb, errB := strconv.Atoi(strings.TrimSpace(b))
	if errA == nil && errB == nil && na != nb {
		return na < nb
	}
	return strings.ToLower(a) < strings.ToLower(b)
}

func containsString(slice []string, target string) bool {
	for _, s := range slice {
		if s == target {
			return true
		}
	}
	return false
}

func boolToIntVal(b bool) int {
	if b {
		return 1
	}
	return 0
}

func boolPtr(b bool) *bool {
	return &b
}

func boolPtrIfTrue(b bool) *bool {
	if !b {
		return nil
	}
	t := true
	return &t
}

func int64Ptr(v int64) *int64 {
	return &v
}

func int64PtrVal(p *int64) int64 {
	if p == nil {
		return 0
	}
	return *p
}

func float64Ptr(v float64) *float64 {
	return &v
}
