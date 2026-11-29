package gtfs

import (
	"container/list"
	"context"
	"database/sql"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	_ "modernc.org/sqlite"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	sqliteDriverName = "sqlite"
	defaultMaxOpenDB = 12
	stopTimesBatchSz = 10_000
)

var (
	// ErrDatabaseNotFound indicates no SQLite database exists on disk for the requested feed (or store disabled).
	ErrDatabaseNotFound = errors.New("gtfs sqlite database not found")
	// ErrStopTimesNotReady indicates stop_times has not yet been ingested into SQLite for the feed.
	ErrStopTimesNotReady = errors.New("gtfs stop_times not indexed")
)

// SQLiteStoreOptions configures GtfsSqliteStore behavior and pool sizing.
type SQLiteStoreOptions struct {
	CacheDir   string
	Enabled    *bool
	MaxOpenDBs int
	ZipLoader  *ZipLoader
}

// SqliteStopRow mirrors TS SqliteStopRow for R-Tree bbox, lookup, and search results.
type SqliteStopRow struct {
	StopID  string
	Meta    GtfsStopMeta
	IsMetro bool
}

// SqliteRouteRow pairs a route_id with its parsed route metadata.
type SqliteRouteRow struct {
	RouteID string
	Meta    GtfsRouteMeta
}

// SqliteTripContext mirrors TS SqliteTripContext returned by GetTripContext.
type SqliteTripContext struct {
	TripID           string
	TripMeta         *GtfsTripMeta
	MatchedExactTrip bool
	RouteMeta        *GtfsRouteMeta
	Shape            []models.CoordPair
	AgencyTimezone   string
}

// SqliteStopTimeRow represents a stop call along a single trip ordered by stop_sequence.
type SqliteStopTimeRow struct {
	StopID     string
	Sequence   int
	ArrivalSec *int
}

// SqliteStopArrivalRow represents an arrival/departure entry at a stop.
type SqliteStopArrivalRow struct {
	TripID      string
	StopID      string
	Sec         int
	Sequence    int
	RouteID     string
	Headsign    string
	ServiceID   string
	DirectionID int
}

// StoreMeta holds metadata keys persisted in the SQLite `meta` table.
type StoreMeta struct {
	URL            string
	SavedAt        int64
	AgencyTimezone string
	HasMetroRoutes bool
	StopTimesReady bool
}

// StoreDiagnostics reports active SQLite capabilities and prepared statement cache usage.
type StoreDiagnostics struct {
	HasRTree         bool
	HasFTS           bool
	CachedStatements int
	Driver           string
}

type openDBEntry struct {
	storageKey string
	db         *sql.DB
	hasRtree   bool
	hasFts     bool
	calTable   string

	rwMu   sync.RWMutex
	closed bool
	pins   int

	stmtMu sync.Mutex
	stmts  map[string]*sql.Stmt
}

func (e *openDBEntry) getStmt(key, query string) (*sql.Stmt, error) {
	e.stmtMu.Lock()
	defer e.stmtMu.Unlock()
	if e.closed {
		return nil, errors.New("sqlite db entry closed")
	}
	if st, ok := e.stmts[key]; ok {
		return st, nil
	}
	st, err := e.db.Prepare(query)
	if err != nil {
		return nil, err
	}
	e.stmts[key] = st
	return st, nil
}

func (e *openDBEntry) clearStmtsLocked() {
	e.stmtMu.Lock()
	for k, st := range e.stmts {
		_ = st.Close()
		delete(e.stmts, k)
	}
	e.stmtMu.Unlock()
}

func (e *openDBEntry) close() {
	e.rwMu.Lock()
	defer e.rwMu.Unlock()
	if e.closed {
		return
	}
	e.closed = true
	e.clearStmtsLocked()
	_ = e.db.Close()
}

type stopTimesFlight struct {
	done chan struct{}
	ok   bool
	err  error
}

// SQLiteStore manages per-feed SQLite databases with R-Tree spatial indexing, FTS5 search,
// batched stop_times ingestion, prepared statement caching, and an LRU handle pool (maxOpenDbs = 12).
type SQLiteStore struct {
	enabled    bool
	cacheDir   string
	maxOpenDBs int
	zipLoader  *ZipLoader

	mu               sync.Mutex
	lruList          *list.List
	openDBs          map[string]*list.Element
	feedToStorageKey map[string]string

	inFlightMu        sync.Mutex
	inFlightStopTimes map[string]*stopTimesFlight
}

// NewSQLiteStore creates a SQLiteStore backed by modernc.org/sqlite ("sqlite").
func NewSQLiteStore(opts SQLiteStoreOptions) *SQLiteStore {
	enabled := os.Getenv("GTFS_SQLITE_ENABLED") != "false" && os.Getenv("GTFS_DISK_CACHE") != "false"
	if opts.Enabled != nil {
		enabled = *opts.Enabled
	}

	cacheDir := strings.TrimSpace(opts.CacheDir)
	if cacheDir == "" {
		cacheDir = strings.TrimSpace(os.Getenv("GTFS_CACHE_DIR"))
	}
	if cacheDir == "" {
		cacheDir = filepath.Join(".", ".cache", "gtfs")
	}
	if abs, err := filepath.Abs(cacheDir); err == nil {
		cacheDir = abs
	}

	maxDBs := opts.MaxOpenDBs
	if maxDBs <= 0 {
		maxDBs = defaultMaxOpenDB
	}

	loader := opts.ZipLoader
	if loader == nil {
		loader = NewZipLoader(ZipLoaderOptions{CacheDir: cacheDir})
	}

	return &SQLiteStore{
		enabled:           enabled,
		cacheDir:          cacheDir,
		maxOpenDBs:        maxDBs,
		zipLoader:         loader,
		lruList:           list.New(),
		openDBs:           make(map[string]*list.Element, maxDBs),
		feedToStorageKey:  make(map[string]string, 32),
		inFlightStopTimes: make(map[string]*stopTimesFlight),
	}
}

// Enabled reports whether SQLite caching is active.
func (s *SQLiteStore) Enabled() bool {
	return s.enabled
}

// CacheDir returns the resolved root directory where feed SQLite files are stored.
func (s *SQLiteStore) CacheDir() string {
	return s.cacheDir
}

// OpenDBCount returns the current number of open SQLite handles in the LRU pool.
func (s *SQLiteStore) OpenDBCount() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.openDBs)
}

func sanitizeFeedKey(feedID string) string {
	var b strings.Builder
	b.Grow(len(feedID))
	for i := 0; i < len(feedID); i++ {
		c := feedID[i]
		isValid := (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-'
		if isValid {
			b.WriteByte(c)
		} else {
			b.WriteByte('_')
		}
	}
	if b.Len() == 0 {
		return "feed"
	}
	return b.String()
}

func (s *SQLiteStore) getStorageKey(feedID, rawURL string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if strings.TrimSpace(rawURL) != "" {
		k := HashURLKey(rawURL)
		s.feedToStorageKey[feedID] = k
		return k
	}
	if existing, ok := s.feedToStorageKey[feedID]; ok {
		return existing
	}
	return sanitizeFeedKey(feedID)
}

func (s *SQLiteStore) dbPath(storageKey string) string {
	return filepath.Join(s.cacheDir, storageKey, "gtfs.sqlite")
}

func fileExists(p string) bool {
	st, err := os.Stat(p)
	return err == nil && !st.IsDir()
}

// HasDatabase reports whether a persisted SQLite database file exists for feedID/rawURL.
func (s *SQLiteStore) HasDatabase(feedID, rawURL string) bool {
	if !s.enabled {
		return false
	}
	key := s.getStorageKey(feedID, rawURL)
	if fileExists(s.dbPath(key)) {
		return true
	}
	fallbackKey := sanitizeFeedKey(feedID)
	if fallbackKey != key && fileExists(s.dbPath(fallbackKey)) {
		s.mu.Lock()
		s.feedToStorageKey[feedID] = fallbackKey
		s.mu.Unlock()
		return true
	}
	return false
}

func openSQLiteDSN(filePath string, queryOnly bool) string {
	dsn := filePath + "?_busy_timeout=5000&_journal_mode=WAL&_synchronous=NORMAL&_pragma=cache_size(-2048)&_pragma=temp_store(MEMORY)&_pragma=mmap_size(0)"
	if queryOnly {
		dsn = filePath + "?_busy_timeout=5000&_query_only=1&_pragma=temp_store(MEMORY)"
	}
	return dsn
}

func (s *SQLiteStore) getEntry(feedID, rawURL string) (*openDBEntry, error) {
	if !s.enabled {
		return nil, ErrDatabaseNotFound
	}
	key := s.getStorageKey(feedID, rawURL)

	s.mu.Lock()
	if elem, ok := s.openDBs[key]; ok {
		s.lruList.MoveToFront(elem)
		ent := elem.Value.(*openDBEntry)
		if !ent.closed {
			s.mu.Unlock()
			return ent, nil
		}
		s.lruList.Remove(elem)
		delete(s.openDBs, key)
	}
	s.mu.Unlock()

	filePath := s.dbPath(key)
	if !fileExists(filePath) {
		fallbackKey := sanitizeFeedKey(feedID)
		if fallbackKey != key && fileExists(s.dbPath(fallbackKey)) {
			key = fallbackKey
			filePath = s.dbPath(key)
			s.mu.Lock()
			s.feedToStorageKey[feedID] = key
			if elem, ok := s.openDBs[key]; ok {
				s.lruList.MoveToFront(elem)
				ent := elem.Value.(*openDBEntry)
				if !ent.closed {
					s.mu.Unlock()
					return ent, nil
				}
			}
			s.mu.Unlock()
		} else {
			return nil, ErrDatabaseNotFound
		}
	}

	db, err := sql.Open(sqliteDriverName, openSQLiteDSN(filePath, false))
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)

	if _, pingErr := db.Exec("SELECT 1"); pingErr != nil {
		_ = db.Close()
		return nil, pingErr
	}

	hasRtree := sqliteMasterExists(db, "table", "stops_rtree")
	hasFtsTbl := sqliteMasterExists(db, "table", "stops_fts")
	hasNameIdx := sqliteMasterExists(db, "index", "idx_stops_name_lower")
	hasFts := hasFtsTbl && hasNameIdx
	if !hasFts {
		hasFts = ensureSearchIndexes(db)
	}

	calTable := "calendar"
	if !sqliteMasterExists(db, "table", "calendar") && sqliteMasterExists(db, "table", "services") {
		calTable = "services"
	}

	ent := &openDBEntry{
		storageKey: key,
		db:         db,
		hasRtree:   hasRtree,
		hasFts:     hasFts,
		calTable:   calTable,
		stmts:      make(map[string]*sql.Stmt, 12),
	}

	s.mu.Lock()
	// Re-check if another goroutine opened the same key concurrently.
	if existingElem, ok := s.openDBs[key]; ok {
		s.lruList.MoveToFront(existingElem)
		existingEnt := existingElem.Value.(*openDBEntry)
		if !existingEnt.closed {
			s.mu.Unlock()
			_ = db.Close()
			return existingEnt, nil
		}
		s.lruList.Remove(existingElem)
		delete(s.openDBs, key)
	}

	var evicted []*openDBEntry
	for len(s.openDBs) >= s.maxOpenDBs {
		victim := s.pickLRUEvictionLocked()
		if victim == nil {
			break
		}
		victimEnt := victim.Value.(*openDBEntry)
		s.lruList.Remove(victim)
		delete(s.openDBs, victimEnt.storageKey)
		evicted = append(evicted, victimEnt)
	}

	elem := s.lruList.PushFront(ent)
	s.openDBs[key] = elem
	s.mu.Unlock()

	for _, oldEnt := range evicted {
		oldEnt.close()
	}
	return ent, nil
}

func (s *SQLiteStore) pickLRUEvictionLocked() *list.Element {
	for e := s.lruList.Back(); e != nil; e = e.Prev() {
		ent := e.Value.(*openDBEntry)
		if ent.pins == 0 {
			return e
		}
	}
	return nil
}

func (s *SQLiteStore) closeDBByKey(storageKey string) {
	s.mu.Lock()
	elem, ok := s.openDBs[storageKey]
	var ent *openDBEntry
	if ok {
		ent = elem.Value.(*openDBEntry)
		s.lruList.Remove(elem)
		delete(s.openDBs, storageKey)
	}
	s.mu.Unlock()

	if ent != nil {
		ent.close()
	}
}

// CloseFeed closes any cached SQLite handle for feedID/rawURL.
func (s *SQLiteStore) CloseFeed(feedID, rawURL string) {
	s.closeDBByKey(s.getStorageKey(feedID, rawURL))
}

// CloseAll closes every open SQLite handle in the LRU pool.
func (s *SQLiteStore) CloseAll() {
	s.mu.Lock()
	entries := make([]*openDBEntry, 0, len(s.openDBs))
	for _, elem := range s.openDBs {
		entries = append(entries, elem.Value.(*openDBEntry))
	}
	s.lruList.Init()
	s.openDBs = make(map[string]*list.Element, s.maxOpenDBs)
	s.mu.Unlock()

	for _, ent := range entries {
		ent.close()
	}
}

func sqliteMasterExists(db *sql.DB, objType, name string) bool {
	var dummy int
	err := db.QueryRow("SELECT 1 FROM sqlite_master WHERE type = ? AND name = ? LIMIT 1", objType, name).Scan(&dummy)
	return err == nil
}

func ensureSearchIndexes(db *sql.DB) bool {
	_, _ = db.Exec(`
		CREATE INDEX IF NOT EXISTS idx_stops_name_lower ON stops(LOWER(name));
		CREATE INDEX IF NOT EXISTS idx_stops_code_lower ON stops(LOWER(code));
		CREATE INDEX IF NOT EXISTS idx_stops_metro ON stops(is_metro) WHERE is_metro = 1;
		CREATE INDEX IF NOT EXISTS idx_routes_long_lower ON routes(LOWER(long_name));
	`)
	if !sqliteMasterExists(db, "table", "stops_fts") {
		_, err := db.Exec(`
			CREATE VIRTUAL TABLE IF NOT EXISTS stops_fts USING fts5(
				stop_id UNINDEXED,
				name,
				code,
				content='stops',
				content_rowid='rowid',
				tokenize='unicode61 remove_diacritics 2'
			);
			INSERT INTO stops_fts(stops_fts) VALUES('rebuild');
		`)
		if err != nil {
			return false
		}
	}
	return true
}

// GetDiagnostics returns R-Tree, FTS5, prepared statement cache count, and driver diagnostics for feedID.
func (s *SQLiteStore) GetDiagnostics(feedID string) (*StoreDiagnostics, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}
	ent.stmtMu.Lock()
	stmtCount := len(ent.stmts)
	ent.stmtMu.Unlock()
	return &StoreDiagnostics{
		HasRTree:         ent.hasRtree,
		HasFTS:           ent.hasFts,
		CachedStatements: stmtCount,
		Driver:           sqliteDriverName,
	}, nil
}

// SaveCompactIndex atomically writes a CompactGtfsIndex into `<cacheDir>/<storageKey>/gtfs.sqlite`
// with R-Tree 2D spatial indexing (`stops_rtree`), FTS5 unicode61 diacritic-insensitive search (`stops_fts`),
// binary Float32 shapes, and optional preservation of existing `stop_times` when URL matches.
func (s *SQLiteStore) SaveCompactIndex(
	ctx context.Context,
	feedID string,
	rawURL string,
	idx *CompactGtfsIndex,
	forceResetStopTimes bool,
) error {
	if !s.enabled || idx == nil {
		return nil
	}
	if err := ctx.Err(); err != nil {
		return err
	}

	key := s.getStorageKey(feedID, rawURL)
	dir := filepath.Join(s.cacheDir, key)
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}

	finalPath := s.dbPath(key)
	tmpPath := fmt.Sprintf("%s.tmp_%d_%d", finalPath, os.Getpid(), time.Now().UnixNano())

	s.closeDBByKey(key)

	db, err := sql.Open(sqliteDriverName, tmpPath)
	if err != nil {
		return err
	}
	db.SetMaxOpenConns(1)

	cleanup := true
	defer func() {
		if cleanup {
			_ = db.Close()
			_ = os.Remove(tmpPath)
		}
	}()

	if _, err := db.Exec(`
		PRAGMA journal_mode = OFF;
		PRAGMA synchronous = OFF;
		PRAGMA temp_store = MEMORY;
	`); err != nil {
		return err
	}

	if _, err := db.Exec(`
		CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
		CREATE TABLE stops (
			stop_id TEXT PRIMARY KEY,
			code TEXT,
			name TEXT NOT NULL,
			desc_text TEXT,
			lat REAL NOT NULL,
			lon REAL NOT NULL,
			location_type INTEGER,
			parent_station TEXT,
			is_metro INTEGER NOT NULL DEFAULT 0
		);
		CREATE TABLE routes (
			route_id TEXT PRIMARY KEY,
			short_name TEXT NOT NULL,
			short_upper TEXT NOT NULL,
			long_name TEXT NOT NULL,
			route_type INTEGER
		);
		CREATE TABLE trips (
			trip_id TEXT PRIMARY KEY,
			route_id TEXT NOT NULL,
			service_id TEXT,
			headsign TEXT NOT NULL,
			direction_id INTEGER NOT NULL,
			shape_id TEXT NOT NULL
		);
		CREATE TABLE shapes (
			shape_id TEXT PRIMARY KEY,
			coords BLOB NOT NULL
		);
		CREATE TABLE calendar (
			service_id TEXT PRIMARY KEY,
			mon INTEGER NOT NULL,
			tue INTEGER NOT NULL,
			wed INTEGER NOT NULL,
			thu INTEGER NOT NULL,
			fri INTEGER NOT NULL,
			sat INTEGER NOT NULL,
			sun INTEGER NOT NULL,
			start_date TEXT NOT NULL,
			end_date TEXT NOT NULL
		);
		CREATE VIEW services AS SELECT * FROM calendar;
		CREATE TABLE service_exceptions (
			service_id TEXT NOT NULL,
			date TEXT NOT NULL,
			exception_type INTEGER NOT NULL
		);
		CREATE TABLE stop_times (
			trip_id TEXT NOT NULL,
			stop_id TEXT NOT NULL,
			seq INTEGER NOT NULL,
			arrival_sec INTEGER
		);
	`); err != nil {
		return err
	}

	tx, err := db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() {
		if tx != nil {
			_ = tx.Rollback()
		}
	}()

	insertMeta, err := tx.Prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)")
	if err != nil {
		return err
	}
	defer insertMeta.Close()

	insertStop, err := tx.Prepare(
		"INSERT OR REPLACE INTO stops (stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
	)
	if err != nil {
		return err
	}
	defer insertStop.Close()

	insertRoute, err := tx.Prepare(
		"INSERT OR REPLACE INTO routes (route_id, short_name, short_upper, long_name, route_type) VALUES (?, ?, ?, ?, ?)",
	)
	if err != nil {
		return err
	}
	defer insertRoute.Close()

	insertTrip, err := tx.Prepare(
		"INSERT OR REPLACE INTO trips (trip_id, route_id, service_id, headsign, direction_id, shape_id) VALUES (?, ?, ?, ?, ?, ?)",
	)
	if err != nil {
		return err
	}
	defer insertTrip.Close()

	insertShape, err := tx.Prepare("INSERT OR REPLACE INTO shapes (shape_id, coords) VALUES (?, ?)")
	if err != nil {
		return err
	}
	defer insertShape.Close()

	insertCal, err := tx.Prepare(
		"INSERT OR REPLACE INTO calendar (service_id, mon, tue, wed, thu, fri, sat, sun, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
	)
	if err != nil {
		return err
	}
	defer insertCal.Close()

	insertExc, err := tx.Prepare(
		"INSERT INTO service_exceptions (service_id, date, exception_type) VALUES (?, ?, ?)",
	)
	if err != nil {
		return err
	}
	defer insertExc.Close()

	tz := idx.AgencyTimezone
	if strings.TrimSpace(tz) == "" {
		tz = "Europe/Rome"
	}
	hasMetroStr := "0"
	if idx.HasMetroRoutes {
		hasMetroStr = "1"
	}
	if _, err := insertMeta.Exec("url", rawURL); err != nil {
		return err
	}
	if _, err := insertMeta.Exec("savedAt", strconv.FormatInt(time.Now().UnixMilli(), 10)); err != nil {
		return err
	}
	if _, err := insertMeta.Exec("agencyTimezone", tz); err != nil {
		return err
	}
	if _, err := insertMeta.Exec("hasMetroRoutes", hasMetroStr); err != nil {
		return err
	}
	if _, err := insertMeta.Exec("stopTimesReady", "0"); err != nil {
		return err
	}

	for stopID, sm := range idx.Stops {
		var codeVal, descVal, parentVal any
		if sm.Code != "" {
			codeVal = sm.Code
		}
		if sm.Desc != "" {
			descVal = sm.Desc
		}
		if sm.ParentStation != "" {
			parentVal = sm.ParentStation
		}
		var locVal any
		if sm.LocationType != nil {
			locVal = *sm.LocationType
		}
		isMetro := 0
		if _, ok := idx.MetroStopIDs[stopID]; ok {
			isMetro = 1
		}
		if _, err := insertStop.Exec(stopID, codeVal, sm.Name, descVal, sm.Lat, sm.Lon, locVal, parentVal, isMetro); err != nil {
			return err
		}
	}

	for routeID, r := range idx.Routes {
		var rtVal any
		if r.RouteType != nil {
			rtVal = *r.RouteType
		}
		shortUpper := strings.ToUpper(strings.TrimSpace(r.ShortName))
		if _, err := insertRoute.Exec(routeID, r.ShortName, shortUpper, r.LongName, rtVal); err != nil {
			return err
		}
	}

	for tripID, t := range idx.Trips {
		var svcVal any
		if t.ServiceID != "" {
			svcVal = t.ServiceID
		}
		if _, err := insertTrip.Exec(tripID, t.RouteID, svcVal, t.Headsign, t.DirectionID, t.ShapeID); err != nil {
			return err
		}
	}

	for shapeID, coords := range idx.Shapes {
		if _, err := insertShape.Exec(shapeID, PackShapeFloat32(coords)); err != nil {
			return err
		}
	}

	for svcID, c := range idx.Calendar {
		if _, err := insertCal.Exec(
			svcID,
			boolToInt(c.Days[0]),
			boolToInt(c.Days[1]),
			boolToInt(c.Days[2]),
			boolToInt(c.Days[3]),
			boolToInt(c.Days[4]),
			boolToInt(c.Days[5]),
			boolToInt(c.Days[6]),
			c.StartDate,
			c.EndDate,
		); err != nil {
			return err
		}
	}

	for svcID, list := range idx.CalendarDates {
		for _, ex := range list {
			if _, err := insertExc.Exec(svcID, ex.Date, ex.ExceptionType); err != nil {
				return err
			}
		}
	}

	if err := tx.Commit(); err != nil {
		return err
	}
	tx = nil

	// Build R-Tree 2D spatial index on stops (graceful fallback to B-Tree index if unavailable).
	_, _ = db.Exec(`
		CREATE VIRTUAL TABLE stops_rtree USING rtree(id, min_lat, max_lat, min_lon, max_lon);
		INSERT INTO stops_rtree (id, min_lat, max_lat, min_lon, max_lon)
		SELECT rowid, lat, lat, lon, lon FROM stops;
	`)

	if _, err := db.Exec(`
		CREATE INDEX idx_stops_lat_lon ON stops(lat, lon);
		CREATE INDEX idx_stops_name ON stops(name);
		CREATE INDEX idx_routes_short_upper ON routes(short_upper);
		CREATE INDEX idx_trips_route_dir ON trips(route_id, direction_id);
		CREATE INDEX idx_se_svc ON service_exceptions(service_id);
		CREATE INDEX idx_se_date ON service_exceptions(date);
	`); err != nil {
		return err
	}
	ensureSearchIndexes(db)

	if !forceResetStopTimes && fileExists(finalPath) {
		if canReuseExistingStopTimes(finalPath, rawURL) {
			escaped := strings.ReplaceAll(finalPath, "'", "''")
			if _, attachErr := db.Exec(fmt.Sprintf("ATTACH DATABASE '%s' AS old_db", escaped)); attachErr == nil {
				if _, copyErr := db.Exec("INSERT INTO stop_times SELECT trip_id, stop_id, seq, arrival_sec FROM old_db.stop_times"); copyErr == nil {
					_, _ = db.Exec(`
						CREATE INDEX idx_st_trip ON stop_times(trip_id, seq);
						CREATE INDEX idx_st_stop ON stop_times(stop_id);
						INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1');
					`)
				}
				_, _ = db.Exec("DETACH DATABASE old_db")
			}
		}
	}

	_, _ = db.Exec("PRAGMA optimize; PRAGMA journal_mode = WAL;")
	if err := db.Close(); err != nil {
		return err
	}

	_ = os.Remove(finalPath + "-wal")
	_ = os.Remove(finalPath + "-shm")
	if err := os.Rename(tmpPath, finalPath); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func canReuseExistingStopTimes(finalPath, rawURL string) bool {
	oldDB, err := sql.Open(sqliteDriverName, openSQLiteDSN(finalPath, true))
	if err != nil {
		return false
	}
	defer oldDB.Close()

	var ready, oldURL string
	_ = oldDB.QueryRow("SELECT value FROM meta WHERE key = 'stopTimesReady'").Scan(&ready)
	_ = oldDB.QueryRow("SELECT value FROM meta WHERE key = 'url'").Scan(&oldURL)
	return ready == "1" && oldURL == rawURL
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}

// EnsureStopTimesIndexed streams `stop_times.txt` into SQLite in 10,000-row transactions and builds indexes.
func (s *SQLiteStore) EnsureStopTimesIndexed(
	ctx context.Context,
	feedID string,
	rawURL string,
	headers map[string]string,
	forceRefresh bool,
) (bool, error) {
	if !s.enabled || strings.TrimSpace(rawURL) == "" {
		return false, nil
	}
	key := s.getStorageKey(feedID, rawURL)
	if !fileExists(s.dbPath(key)) {
		return false, ErrDatabaseNotFound
	}

	mode := "normal"
	if forceRefresh {
		mode = "force"
	}
	flightKey := key + ":" + mode

	s.inFlightMu.Lock()
	if fl, ok := s.inFlightStopTimes[flightKey]; ok {
		s.inFlightMu.Unlock()
		select {
		case <-fl.done:
			return fl.ok, fl.err
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
	fl := &stopTimesFlight{done: make(chan struct{})}
	s.inFlightStopTimes[flightKey] = fl
	s.inFlightMu.Unlock()

	ok, err := s.runEnsureStopTimes(ctx, feedID, rawURL, headers, forceRefresh)

	s.inFlightMu.Lock()
	fl.ok = ok
	fl.err = err
	close(fl.done)
	delete(s.inFlightStopTimes, flightKey)
	s.inFlightMu.Unlock()

	return ok, err
}

func (s *SQLiteStore) runEnsureStopTimes(
	ctx context.Context,
	feedID string,
	rawURL string,
	headers map[string]string,
	forceRefresh bool,
) (bool, error) {
	ent, err := s.getEntry(feedID, rawURL)
	if err != nil {
		return false, err
	}

	// Pin entry in LRU so bulk ingestion is never evicted mid-stream.
	s.mu.Lock()
	ent.pins++
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		if ent.pins > 0 {
			ent.pins--
		}
		s.mu.Unlock()
	}()

	if !forceRefresh {
		ent.rwMu.RLock()
		if !ent.closed {
			var ready string
			st, stErr := ent.getStmt("meta_st_ready", "SELECT value FROM meta WHERE key = 'stopTimesReady'")
			if stErr == nil {
				_ = st.QueryRow().Scan(&ready)
			}
			if ready == "1" {
				ent.rwMu.RUnlock()
				return true, nil
			}
		}
		ent.rwMu.RUnlock()
	}

	ent.rwMu.Lock()
	if ent.closed {
		ent.rwMu.Unlock()
		return false, ErrDatabaseNotFound
	}
	ent.clearStmtsLocked()
	_, _ = ent.db.Exec(`
		DROP INDEX IF EXISTS idx_st_trip;
		DROP INDEX IF EXISTS idx_st_stop;
		DELETE FROM stop_times;
		INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '0');
	`)
	ent.rwMu.Unlock()

	type stRow struct {
		tripID     string
		stopID     string
		seq        int
		arrivalSec sql.NullInt64
	}
	batch := make([]stRow, 0, stopTimesBatchSz)
	totalRows := 0
	var writeErr error

	flushBatch := func() error {
		if len(batch) == 0 {
			return nil
		}
		ent.rwMu.Lock()
		defer ent.rwMu.Unlock()
		if ent.closed {
			return ErrDatabaseNotFound
		}
		tx, txErr := ent.db.BeginTx(ctx, nil)
		if txErr != nil {
			return txErr
		}
		stmt, prepErr := tx.Prepare("INSERT INTO stop_times (trip_id, stop_id, seq, arrival_sec) VALUES (?, ?, ?, ?)")
		if prepErr != nil {
			_ = tx.Rollback()
			return prepErr
		}
		for _, r := range batch {
			var arrVal any
			if r.arrivalSec.Valid {
				arrVal = r.arrivalSec.Int64
			}
			if _, execErr := stmt.Exec(r.tripID, r.stopID, r.seq, arrVal); execErr != nil {
				_ = stmt.Close()
				_ = tx.Rollback()
				return execErr
			}
		}
		_ = stmt.Close()
		if commitErr := tx.Commit(); commitErr != nil {
			return commitErr
		}
		totalRows += len(batch)
		batch = batch[:0]
		return nil
	}

	tripCol, stopCol, seqCol, arrCol, depCol := -1, -1, -1, -1, -1
	streamErr := s.zipLoader.StreamZipEntryLines(
		ctx,
		rawURL,
		"stop_times.txt",
		headers,
		45*time.Second,
		false,
		func(line string, lineIdx int) bool {
			if lineIdx == 0 {
				cleaned := strings.TrimPrefix(line, "\uFEFF")
				hdrs := ParseCSVLine(cleaned)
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
			cols := ParseCSVLine(line)
			if tripCol >= len(cols) || stopCol >= len(cols) {
				return true
			}
			tid := strings.TrimSpace(cols[tripCol])
			sid := strings.TrimSpace(cols[stopCol])
			if tid == "" || sid == "" {
				return true
			}
			seq := 0
			if seqCol >= 0 && seqCol < len(cols) {
				if parsed, err := strconv.Atoi(strings.TrimSpace(cols[seqCol])); err == nil {
					seq = parsed
				}
			}
			var rawTime string
			if arrCol >= 0 && arrCol < len(cols) {
				rawTime = strings.TrimSpace(cols[arrCol])
			}
			if rawTime == "" && depCol >= 0 && depCol < len(cols) {
				rawTime = strings.TrimSpace(cols[depCol])
			}
			var arrSec sql.NullInt64
			if rawTime != "" {
				if sec, ok := ParseGtfsClockToSec(rawTime); ok {
					arrSec = sql.NullInt64{Int64: int64(sec), Valid: true}
				}
			}
			batch = append(batch, stRow{
				tripID:     tid,
				stopID:     sid,
				seq:        seq,
				arrivalSec: arrSec,
			})
			if len(batch) >= stopTimesBatchSz {
				if fErr := flushBatch(); fErr != nil {
					writeErr = fErr
					return false
				}
			}
			return true
		},
	)

	if writeErr != nil {
		return false, writeErr
	}
	if streamErr != nil {
		return false, streamErr
	}
	if fErr := flushBatch(); fErr != nil {
		return false, fErr
	}
	if totalRows == 0 {
		return false, nil
	}

	ent.rwMu.Lock()
	defer ent.rwMu.Unlock()
	if ent.closed {
		return false, ErrDatabaseNotFound
	}
	if _, err := ent.db.Exec(`
		CREATE INDEX idx_st_trip ON stop_times(trip_id, seq);
		CREATE INDEX idx_st_stop ON stop_times(stop_id);
		PRAGMA optimize;
		INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1');
	`); err != nil {
		return false, err
	}
	return true, nil
}

// GetMeta returns metadata stored in the SQLite `meta` table for feedID.
func (s *SQLiteStore) GetMeta(feedID string) (*StoreMeta, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	st, err := ent.getStmt("meta_all", "SELECT key, value FROM meta")
	if err != nil {
		return nil, err
	}
	rows, err := st.Query()
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	kv := make(map[string]string, 6)
	for rows.Next() {
		var k string
		var v sql.NullString
		if scanErr := rows.Scan(&k, &v); scanErr != nil {
			return nil, scanErr
		}
		kv[k] = v.String
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	savedAt, _ := strconv.ParseInt(kv["savedAt"], 10, 64)
	tz := kv["agencyTimezone"]
	if tz == "" {
		tz = "Europe/Rome"
	}
	return &StoreMeta{
		URL:            kv["url"],
		SavedAt:        savedAt,
		AgencyTimezone: tz,
		HasMetroRoutes: kv["hasMetroRoutes"] == "1",
		StopTimesReady: kv["stopTimesReady"] == "1",
	}, nil
}

func scanStopRows(rows *sql.Rows) ([]SqliteStopRow, error) {
	var out []SqliteStopRow
	for rows.Next() {
		var (
			stopID   string
			code     sql.NullString
			name     string
			desc     sql.NullString
			lat, lon float64
			locType  sql.NullInt64
			parent   sql.NullString
			isMetro  int
		)
		if err := rows.Scan(&stopID, &code, &name, &desc, &lat, &lon, &locType, &parent, &isMetro); err != nil {
			return nil, err
		}
		out = append(out, SqliteStopRow{
			StopID:  stopID,
			IsMetro: isMetro == 1,
			Meta: GtfsStopMeta{
				Name:          name,
				Code:          code.String,
				Desc:          desc.String,
				Lat:           lat,
				Lon:           lon,
				LocationType:  nullIntPtr(locType),
				ParentStation: parent.String,
			},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

func nullIntPtr(v sql.NullInt64) *int {
	if !v.Valid {
		return nil
	}
	n := int(v.Int64)
	return &n
}

// QueryStopsInBBox queries stops inside the given geographic bounding box using `stops_rtree` when available,
// falling back gracefully to B-Tree `stops(lat, lon)` range queries.
func (s *SQLiteStore) QueryStopsInBBox(
	feedID string,
	minLat, maxLat, minLon, maxLon float64,
) ([]SqliteStopRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	if minLat > maxLat {
		minLat, maxLat = maxLat, minLat
	}

	lonRanges := [][2]float64{{minLon, maxLon}}
	if minLon > maxLon {
		lonRanges = [][2]float64{{minLon, 180.0}, {-180.0, maxLon}}
	}

	var st *sql.Stmt
	if ent.hasRtree {
		st, err = ent.getStmt(
			"stops_bbox_rtree",
			`SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro
			 FROM stops_rtree r
			 JOIN stops s ON s.rowid = r.id
			 WHERE r.max_lat >= ? AND r.min_lat <= ? AND r.max_lon >= ? AND r.min_lon <= ?`,
		)
	} else {
		st, err = ent.getStmt(
			"stops_bbox_btree",
			`SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro
			 FROM stops
			 WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?`,
		)
	}
	if err != nil {
		return nil, err
	}

	result := make([]SqliteStopRow, 0, 32)
	seen := make(map[string]struct{})
	for _, lr := range lonRanges {
		rows, qErr := st.Query(minLat, maxLat, lr[0], lr[1])
		if qErr != nil {
			return nil, qErr
		}
		batch, sErr := scanStopRows(rows)
		_ = rows.Close()
		if sErr != nil {
			return nil, sErr
		}
		if len(lonRanges) == 1 {
			return batch, nil
		}
		for _, r := range batch {
			if _, ok := seen[r.StopID]; !ok {
				seen[r.StopID] = struct{}{}
				result = append(result, r)
			}
		}
	}
	return result, nil
}

// GetStop looks up a single stop by stop_id. Returns (nil, nil) if not present in the DB.
func (s *SQLiteStore) GetStop(feedID, stopID string) (*SqliteStopRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	st, err := ent.getStmt(
		"stop_by_id",
		"SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE stop_id = ?",
	)
	if err != nil {
		return nil, err
	}
	var (
		sid      string
		code     sql.NullString
		name     string
		desc     sql.NullString
		lat, lon float64
		locType  sql.NullInt64
		parent   sql.NullString
		isMetro  int
	)
	err = st.QueryRow(stopID).Scan(&sid, &code, &name, &desc, &lat, &lon, &locType, &parent, &isMetro)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &SqliteStopRow{
		StopID:  sid,
		IsMetro: isMetro == 1,
		Meta: GtfsStopMeta{
			Name:          name,
			Code:          code.String,
			Desc:          desc.String,
			Lat:           lat,
			Lon:           lon,
			LocationType:  nullIntPtr(locType),
			ParentStation: parent.String,
		},
	}, nil
}

// GetStopsByIDs returns a map of stop_id -> GtfsStopMeta for the requested stopIDs.
func (s *SQLiteStore) GetStopsByIDs(feedID string, stopIDs []string) (map[string]GtfsStopMeta, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	out := make(map[string]GtfsStopMeta, len(stopIDs))
	if len(stopIDs) == 0 {
		return out, nil
	}

	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	st, err := ent.getStmt(
		"stop_meta_by_id",
		"SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station FROM stops WHERE stop_id = ?",
	)
	if err != nil {
		return nil, err
	}
	for _, id := range stopIDs {
		var (
			sid      string
			code     sql.NullString
			name     string
			desc     sql.NullString
			lat, lon float64
			locType  sql.NullInt64
			parent   sql.NullString
		)
		if qErr := st.QueryRow(id).Scan(&sid, &code, &name, &desc, &lat, &lon, &locType, &parent); qErr == nil {
			out[sid] = GtfsStopMeta{
				Name:          name,
				Code:          code.String,
				Desc:          desc.String,
				Lat:           lat,
				Lon:           lon,
				LocationType:  nullIntPtr(locType),
				ParentStation: parent.String,
			}
		}
	}
	return out, nil
}

// SearchStops searches stops using FTS5 unicode61 diacritic-insensitive matching with fallback to LIKE / exact code/ID.
func (s *SQLiteStore) SearchStops(feedID, token, rawLower string, limit int) ([]SqliteStopRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 60
	}

	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	ordered := make([]SqliteStopRow, 0, limit)
	seen := make(map[string]struct{}, limit)
	appendUnique := func(batch []SqliteStopRow) {
		for _, r := range batch {
			if len(ordered) >= limit {
				break
			}
			if _, ok := seen[r.StopID]; ok {
				continue
			}
			seen[r.StopID] = struct{}{}
			ordered = append(ordered, r)
		}
	}

	ftsClean := geo.NormalizeStopName(token)
	if ent.hasFts && ftsClean != "" {
		parts := strings.Fields(ftsClean)
		if len(parts) > 0 {
			quoted := make([]string, 0, len(parts))
			for _, p := range parts {
				cleaned := strings.ReplaceAll(p, `"`, "")
				if cleaned != "" {
					quoted = append(quoted, `"`+cleaned+`"*`)
				}
			}
			if len(quoted) > 0 {
				ftsExpr := strings.Join(quoted, " ")
				if st, stErr := ent.getStmt(
					"stops_search_fts",
					`SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro
					 FROM stops_fts f
					 JOIN stops s ON s.rowid = f.rowid
					 WHERE stops_fts MATCH ?
					 LIMIT ?`,
				); stErr == nil {
					if rows, qErr := st.Query(ftsExpr, limit); qErr == nil {
						if batch, sErr := scanStopRows(rows); sErr == nil {
							appendUnique(batch)
						}
						_ = rows.Close()
					}
				}
			}
		}
	}

	if len(ordered) < limit {
		remaining := limit - len(ordered)
		like := "%" + strings.ToLower(token) + "%"
		if len(ordered) > 0 {
			if st, stErr := ent.getStmt(
				"stops_search_exact",
				"SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE LOWER(code) = ? OR LOWER(stop_id) = ? LIMIT ?",
			); stErr == nil {
				if rows, qErr := st.Query(rawLower, rawLower, remaining); qErr == nil {
					if batch, sErr := scanStopRows(rows); sErr == nil {
						appendUnique(batch)
					}
					_ = rows.Close()
				}
			}
		} else {
			if st, stErr := ent.getStmt(
				"stops_search_like",
				"SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE LOWER(name) LIKE ? OR LOWER(code) = ? OR LOWER(stop_id) = ? LIMIT ?",
			); stErr == nil {
				if rows, qErr := st.Query(like, rawLower, rawLower, limit); qErr == nil {
					if batch, sErr := scanStopRows(rows); sErr == nil {
						appendUnique(batch)
					}
					_ = rows.Close()
				}
			}
		}
	}

	// Fallback accent-insensitive scan if FTS5 was unavailable and LIKE missed diacritic characters (e.g. "nicolo" vs "Nicolò").
	if len(ordered) == 0 && !ent.hasFts && ftsClean != "" {
		if rows, qErr := ent.db.Query(
			"SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops",
		); qErr == nil {
			allRows, sErr := scanStopRows(rows)
			_ = rows.Close()
			if sErr == nil {
				for _, r := range allRows {
					if strings.Contains(geo.NormalizeStopName(r.Meta.Name), ftsClean) ||
						strings.EqualFold(r.Meta.Code, rawLower) ||
						strings.EqualFold(r.StopID, rawLower) {
						appendUnique([]SqliteStopRow{r})
						if len(ordered) >= limit {
							break
						}
					}
				}
			}
		}
	}

	return ordered, nil
}

// SearchRoutes searches static routes with exact -> prefix -> substring ranking on `short_upper` / `long_name`.
func (s *SQLiteStore) SearchRoutes(
	feedID, token string,
	includeAllIfCityMatch bool,
	limit int,
) ([]SqliteRouteRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 40
	}

	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	var rows *sql.Rows
	if includeAllIfCityMatch {
		st, stErr := ent.getStmt(
			"routes_all_lim",
			"SELECT route_id, short_name, long_name, route_type FROM routes LIMIT ?",
		)
		if stErr != nil {
			return nil, stErr
		}
		rows, err = st.Query(limit)
	} else {
		upperTok := strings.ToUpper(strings.TrimSpace(token))
		lowerTok := strings.ToLower(strings.TrimSpace(token))
		st, stErr := ent.getStmt(
			"routes_search_ranked",
			`SELECT route_id, short_name, long_name, route_type
			 FROM routes
			 WHERE short_upper LIKE ? OR LOWER(long_name) LIKE ?
			 ORDER BY CASE
			   WHEN short_upper = ? THEN 0
			   WHEN short_upper LIKE ? THEN 1
			   ELSE 2
			 END, short_upper ASC
			 LIMIT ?`,
		)
		if stErr != nil {
			return nil, stErr
		}
		rows, err = st.Query("%"+upperTok+"%", "%"+lowerTok+"%", upperTok, upperTok+"%", limit)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SqliteRouteRow, 0, limit)
	for rows.Next() {
		var (
			routeID   string
			shortName string
			longName  string
			routeType sql.NullInt64
		)
		if scanErr := rows.Scan(&routeID, &shortName, &longName, &routeType); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, SqliteRouteRow{
			RouteID: routeID,
			Meta: GtfsRouteMeta{
				ShortName: shortName,
				LongName:  longName,
				RouteType: nullIntPtr(routeType),
			},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// GetTripContext resolves trip metadata, fallback route trip, route metadata, and unpacked polyline shape.
func (s *SQLiteStore) GetTripContext(
	feedID, tripID, rawRouteID, shortUpper string,
	dirID int,
	tuRoute string,
) (*SqliteTripContext, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}

	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	tz := "Europe/Rome"
	if st, stErr := ent.getStmt("meta_tz", "SELECT value FROM meta WHERE key = 'agencyTimezone'"); stErr == nil {
		var rawTZ sql.NullString
		if qErr := st.QueryRow().Scan(&rawTZ); qErr == nil && rawTZ.String != "" {
			tz = rawTZ.String
		}
	}

	type tripRowData struct {
		tripID      string
		routeID     string
		serviceID   string
		headsign    string
		directionID int
		shapeID     string
	}
	scanTripRow := func(row *sql.Row) (*tripRowData, bool) {
		var (
			tid, rid, hs, shid string
			sid                sql.NullString
			did                int
		)
		if scanErr := row.Scan(&tid, &rid, &sid, &hs, &did, &shid); scanErr != nil {
			return nil, false
		}
		return &tripRowData{
			tripID:      tid,
			routeID:     rid,
			serviceID:   sid.String,
			headsign:    hs,
			directionID: did,
			shapeID:     shid,
		}, true
	}

	var matchedTrip *tripRowData
	matchedExact := false

	if tripID != "" {
		if st, stErr := ent.getStmt(
			"trip_by_id",
			"SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE trip_id = ?",
		); stErr == nil {
			if tr, ok := scanTripRow(st.QueryRow(tripID)); ok {
				matchedTrip = tr
				matchedExact = true
			}
		}
	}

	strippedRouteID := rawRouteID
	if strings.HasSuffix(strippedRouteID, "U") && len(strippedRouteID) > 1 {
		strippedRouteID = strippedRouteID[:len(strippedRouteID)-1]
	}
	strippedShort := shortUpper
	if strings.HasSuffix(strippedShort, "U") && len(strippedShort) > 1 {
		strippedShort = strippedShort[:len(strippedShort)-1]
	}

	if matchedTrip == nil {
		findByRouteDir, errDir := ent.getStmt(
			"trip_by_route_dir",
			"SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE route_id = ? AND direction_id = ? LIMIT 1",
		)
		findByRoute, errRoute := ent.getStmt(
			"trip_by_route",
			"SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE route_id = ? LIMIT 1",
		)
		if errDir == nil && errRoute == nil {
			routeCandidates := []string{rawRouteID, strippedRouteID, tuRoute}
			for _, rc := range routeCandidates {
				if rc == "" {
					continue
				}
				if tr, ok := scanTripRow(findByRouteDir.QueryRow(rc, dirID)); ok {
					matchedTrip = tr
					break
				}
				if tr, ok := scanTripRow(findByRoute.QueryRow(rc)); ok {
					matchedTrip = tr
					break
				}
			}

			if matchedTrip == nil {
				if findRouteByShort, errShort := ent.getStmt(
					"route_by_short_upper",
					"SELECT route_id FROM routes WHERE short_upper = ? LIMIT 1",
				); errShort == nil {
					for _, sc := range []string{shortUpper, strippedShort} {
						if sc == "" {
							continue
						}
						var resolvedRID string
						if qErr := findRouteByShort.QueryRow(sc).Scan(&resolvedRID); qErr == nil && resolvedRID != "" {
							if tr, ok := scanTripRow(findByRouteDir.QueryRow(resolvedRID, dirID)); ok {
								matchedTrip = tr
								break
							}
							if tr, ok := scanTripRow(findByRoute.QueryRow(resolvedRID)); ok {
								matchedTrip = tr
								break
							}
						}
					}
				}
			}
		}
	}

	effectiveRouteID := ""
	if matchedTrip != nil {
		effectiveRouteID = matchedTrip.routeID
	} else if tuRoute != "" {
		effectiveRouteID = tuRoute
	} else {
		effectiveRouteID = rawRouteID
	}

	var routeMeta *GtfsRouteMeta
	if effectiveRouteID != "" {
		if st, stErr := ent.getStmt(
			"route_by_id",
			"SELECT short_name, long_name, route_type FROM routes WHERE route_id = ?",
		); stErr == nil {
			var (
				sn, ln string
				rt     sql.NullInt64
			)
			if qErr := st.QueryRow(effectiveRouteID).Scan(&sn, &ln, &rt); qErr == nil {
				routeMeta = &GtfsRouteMeta{
					ShortName: sn,
					LongName:  ln,
					RouteType: nullIntPtr(rt),
				}
			}
		}
	}

	var shape []models.CoordPair
	if matchedTrip != nil && matchedTrip.shapeID != "" {
		if st, stErr := ent.getStmt("shape_by_id", "SELECT coords FROM shapes WHERE shape_id = ?"); stErr == nil {
			var blob []byte
			if qErr := st.QueryRow(matchedTrip.shapeID).Scan(&blob); qErr == nil && len(blob) > 0 {
				shape = UnpackShapeFloat32(blob)
			}
		}
	}

	ctxOut := &SqliteTripContext{
		MatchedExactTrip: matchedExact,
		RouteMeta:        routeMeta,
		Shape:            shape,
		AgencyTimezone:   tz,
	}
	if matchedTrip != nil {
		ctxOut.TripID = matchedTrip.tripID
		ctxOut.TripMeta = &GtfsTripMeta{
			RouteID:     matchedTrip.routeID,
			ServiceID:   matchedTrip.serviceID,
			Headsign:    matchedTrip.headsign,
			DirectionID: matchedTrip.directionID,
			ShapeID:     matchedTrip.shapeID,
		}
	}
	return ctxOut, nil
}

// GetActiveServiceIDs resolves active GTFS service_ids for yyyymmdd (YYYYMMDD) and weekdayIdx (0=Mon..6=Sun).
func (s *SQLiteStore) GetActiveServiceIDs(feedID, yyyymmdd string, weekdayIdx int) (map[string]struct{}, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}

	dayCols := [7]string{"mon", "tue", "wed", "thu", "fri", "sat", "sun"}
	if weekdayIdx < 0 || weekdayIdx >= 7 {
		weekdayIdx = 0
	}
	dayCol := dayCols[weekdayIdx]

	active := make(map[string]struct{})
	st, err := ent.getStmt(
		"svc_active_"+dayCol,
		fmt.Sprintf("SELECT service_id FROM %s WHERE %s = 1 AND start_date <= ? AND end_date >= ?", ent.calTable, dayCol),
	)
	if err != nil {
		return nil, err
	}
	rows, err := st.Query(yyyymmdd, yyyymmdd)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var sid string
		if scanErr := rows.Scan(&sid); scanErr != nil {
			_ = rows.Close()
			return nil, scanErr
		}
		active[sid] = struct{}{}
	}
	if rErr := rows.Err(); rErr != nil {
		_ = rows.Close()
		return nil, rErr
	}
	_ = rows.Close()

	excSt, err := ent.getStmt(
		"se_by_date",
		"SELECT service_id, exception_type FROM service_exceptions WHERE date = ?",
	)
	if err != nil {
		return nil, err
	}
	excRows, err := excSt.Query(yyyymmdd)
	if err != nil {
		return nil, err
	}
	defer excRows.Close()
	for excRows.Next() {
		var sid string
		var exType int
		if scanErr := excRows.Scan(&sid, &exType); scanErr != nil {
			return nil, scanErr
		}
		switch exType {
		case 1:
			active[sid] = struct{}{}
		case 2:
			delete(active, sid)
		}
	}
	if err := excRows.Err(); err != nil {
		return nil, err
	}
	return active, nil
}

func checkStopTimesReadyLocked(ent *openDBEntry) error {
	st, err := ent.getStmt("meta_st_ready", "SELECT value FROM meta WHERE key = 'stopTimesReady'")
	if err != nil {
		return err
	}
	var ready string
	if qErr := st.QueryRow().Scan(&ready); qErr != nil || ready != "1" {
		return ErrStopTimesNotReady
	}
	return nil
}

// GetTripStopTimes returns ordered stop calls for tripID from `stop_times`.
func (s *SQLiteStore) GetTripStopTimes(feedID, tripID string) ([]SqliteStopTimeRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}
	if err := checkStopTimesReadyLocked(ent); err != nil {
		return nil, err
	}

	st, err := ent.getStmt(
		"st_by_trip",
		"SELECT stop_id, seq, arrival_sec FROM stop_times WHERE trip_id = ? ORDER BY seq ASC",
	)
	if err != nil {
		return nil, err
	}
	rows, err := st.Query(tripID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SqliteStopTimeRow
	for rows.Next() {
		var (
			sid string
			seq int
			arr sql.NullInt64
		)
		if scanErr := rows.Scan(&sid, &seq, &arr); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, SqliteStopTimeRow{
			StopID:     sid,
			Sequence:   seq,
			ArrivalSec: nullIntPtr(arr),
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// GetStopArrivals returns scheduled arrival rows for a single stop ordered by arrival_sec, seq.
func (s *SQLiteStore) GetStopArrivals(feedID, stopID string) ([]SqliteStopArrivalRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}
	if err := checkStopTimesReadyLocked(ent); err != nil {
		return nil, err
	}

	st, err := ent.getStmt(
		"st_arrivals_by_stop",
		`SELECT st.trip_id, st.seq, st.arrival_sec, COALESCE(t.route_id, ''), COALESCE(t.headsign, ''), COALESCE(t.service_id, ''), COALESCE(t.direction_id, 0)
		 FROM stop_times st
		 LEFT JOIN trips t ON t.trip_id = st.trip_id
		 WHERE st.stop_id = ? AND st.arrival_sec IS NOT NULL
		 ORDER BY st.arrival_sec ASC, st.seq ASC`,
	)
	if err != nil {
		return nil, err
	}
	rows, err := st.Query(stopID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SqliteStopArrivalRow
	for rows.Next() {
		var r SqliteStopArrivalRow
		r.StopID = stopID
		if scanErr := rows.Scan(&r.TripID, &r.Sequence, &r.Sec, &r.RouteID, &r.Headsign, &r.ServiceID, &r.DirectionID); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// GetStopsArrivals mirrors TS getStopsArrivals, returning map[stopID]map[tripID]SqliteStopArrivalRow.
func (s *SQLiteStore) GetStopsArrivals(feedID string, stopIDs []string) (map[string]map[string]SqliteStopArrivalRow, error) {
	if len(stopIDs) == 0 {
		return map[string]map[string]SqliteStopArrivalRow{}, nil
	}
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}
	if err := checkStopTimesReadyLocked(ent); err != nil {
		return nil, err
	}

	st, err := ent.getStmt(
		"st_by_stop",
		"SELECT trip_id, seq, arrival_sec FROM stop_times WHERE stop_id = ?",
	)
	if err != nil {
		return nil, err
	}

	out := make(map[string]map[string]SqliteStopArrivalRow, len(stopIDs))
	for _, sid := range stopIDs {
		byTrip := make(map[string]SqliteStopArrivalRow)
		rows, qErr := st.Query(sid)
		if qErr != nil {
			return nil, qErr
		}
		for rows.Next() {
			var (
				tid string
				seq int
				arr sql.NullInt64
			)
			if scanErr := rows.Scan(&tid, &seq, &arr); scanErr != nil {
				_ = rows.Close()
				return nil, scanErr
			}
			if !arr.Valid {
				continue
			}
			if _, exists := byTrip[tid]; !exists {
				byTrip[tid] = SqliteStopArrivalRow{
					TripID:   tid,
					StopID:   sid,
					Sec:      int(arr.Int64),
					Sequence: seq,
				}
			}
		}
		if rErr := rows.Err(); rErr != nil {
			_ = rows.Close()
			return nil, rErr
		}
		_ = rows.Close()
		out[sid] = byTrip
	}
	return out, nil
}

// GetRoutesByStop returns distinct routes serving stopID via stop_times -> trips -> routes.
func (s *SQLiteStore) GetRoutesByStop(feedID, stopID string) ([]SqliteRouteRow, error) {
	ent, err := s.getEntry(feedID, "")
	if err != nil {
		return nil, err
	}
	ent.rwMu.RLock()
	defer ent.rwMu.RUnlock()
	if ent.closed {
		return nil, ErrDatabaseNotFound
	}
	if err := checkStopTimesReadyLocked(ent); err != nil {
		return nil, err
	}

	st, err := ent.getStmt(
		"routes_by_stop",
		`SELECT DISTINCT r.route_id, r.short_name, r.long_name, r.route_type
		 FROM stop_times st
		 JOIN trips t ON t.trip_id = st.trip_id
		 JOIN routes r ON r.route_id = t.route_id
		 WHERE st.stop_id = ?
		 ORDER BY r.short_upper ASC, r.route_id ASC`,
	)
	if err != nil {
		return nil, err
	}
	rows, err := st.Query(stopID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []SqliteRouteRow
	for rows.Next() {
		var (
			rid, sn, ln string
			rt          sql.NullInt64
		)
		if scanErr := rows.Scan(&rid, &sn, &ln, &rt); scanErr != nil {
			return nil, scanErr
		}
		out = append(out, SqliteRouteRow{
			RouteID: rid,
			Meta: GtfsRouteMeta{
				ShortName: sn,
				LongName:  ln,
				RouteType: nullIntPtr(rt),
			},
		})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// CleanupObsoleteFiles removes leftover temporary `.tmp_*` SQLite/ZIP artifacts inside cacheDir.
func (s *SQLiteStore) CleanupObsoleteFiles() int {
	if s.cacheDir == "" {
		return 0
	}
	cleaned := 0
	_ = filepath.WalkDir(s.cacheDir, func(p string, d os.DirEntry, err error) error {
		if err != nil || d == nil || d.IsDir() {
			return nil
		}
		name := d.Name()
		if strings.Contains(name, ".tmp_") || strings.HasPrefix(name, "gtfs_dl_") {
			if rmErr := os.Remove(p); rmErr == nil {
				cleaned++
			}
		}
		return nil
	})
	return cleaned
}
