package gtfs

import (
	"archive/zip"
	"bytes"
	"context"
	"database/sql"
	"fmt"
	"io"
	"math"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func buildTestZipBytes(t *testing.T, files map[string][]byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatalf("create zip entry %s: %v", name, err)
		}
		if _, err := w.Write(content); err != nil {
			t.Fatalf("write zip entry %s: %v", name, err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatalf("close zip writer: %v", err)
	}
	return buf.Bytes()
}

func makeRealisticMockGTFSZip(t *testing.T) []byte {
	t.Helper()

	var stopsBuf strings.Builder
	stopsBuf.WriteString("stop_id,stop_code,stop_name,stop_desc,stop_lat,stop_lon,location_type,parent_station,level_id\n")
	stopsBuf.WriteString("S1,39,\"Porta Nuova\",\"Stazione FS\",45.06200,7.67800,0,,L0\n")
	stopsBuf.WriteString("S2,40,\"Solferino\",\"Piazza Solferino\",45.06900,7.68100,0,,\n")
	stopsBuf.WriteString("S3,,\"Far Away\",\"\",46.50000,9.00000,0,,\n")
	stopsBuf.WriteString("S4,41,\"San Nicolò\",\"\",45.20000,7.80000,0,,\n")
	stopsBuf.WriteString("S5,252,\"Fermata 252 - Piazza Castello\",\"\",45.07100,7.68600,0,,\n")
	stopsBuf.WriteString("E1,,\"Ingresso Stazione\",\"\",45.06210,7.67820,2,S1,L1\n")

	// Add 2,000 distributed stops to verify R-Tree bbox indexing & filtering.
	for i := 0; i < 2000; i++ {
		lat := 44.0 + float64(i%50)*0.04
		lon := 7.0 + float64(i/50)*0.05
		if lat >= 45.05 && lat <= 45.08 && lon >= 7.66 && lon <= 7.70 {
			continue
		}
		fmt.Fprintf(&stopsBuf, "GRID_%d,,\"Stop %d\",,%.5f,%.5f,0,,\n", i, i, lat, lon)
	}

	var shapesBuf strings.Builder
	shapesBuf.WriteString("shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\n")
	shapesBuf.WriteString("SH1,45.06200,7.67800,1\n")
	shapesBuf.WriteString("SH1,45.06900,7.68100,2\n")
	shapesBuf.WriteString("SH1,45.07100,7.68600,3\n")
	// Add a dense 600-point shape to verify downsampling cap of 450 vertices.
	for i := 0; i < 600; i++ {
		fmt.Fprintf(&shapesBuf, "SH_DENSE,%.5f,%.5f,%d\n", 45.0+float64(i)*0.0001, 7.6+float64(i)*0.0001, i+1)
	}

	files := map[string][]byte{
		"agency.txt": []byte("agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,https://www.gtt.to.it,Europe/Rome\n"),
		"routes.txt": []byte(
			"route_id,route_short_name,route_long_name,route_type,route_color\n" +
				"R1,59,\"Piazza Solferino - Druento\",3,0066CC\n" +
				"R2,5,\"Piazza Arbarello - Orbassano\",3,#FF6600\n" +
				"R3,590,\"Collegno Express\",3,\n" +
				"RM1,M1,\"Fermi - Lingotto\",1,EE2222\n",
		),
		"stops.txt": []byte(stopsBuf.String()),
		"trips.txt": []byte(
			"route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n" +
				"R1,SVC1,T1,Druento,0,SH1\n" +
				"R2,SVC1,T2,Orbassano,1,SH1\n" +
				"R3,SVC_WEEKEND,T3,Collegno,0,SH_DENSE\n" +
				"RM1,SVC1,TM1,Lingotto,0,SH1\n",
		),
		"shapes.txt": []byte(shapesBuf.String()),
		"calendar.txt": []byte(
			"service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\n" +
				"SVC1,1,1,1,1,1,0,0,20260101,20261231\n" +
				"SVC_WEEKEND,0,0,0,0,0,1,1,20260101,20261231\n",
		),
		"calendar_dates.txt": []byte(
			"service_id,date,exception_type\n" +
				"SVC1,20261225,2\n" +
				"SVC_HOLIDAY,20261225,1\n",
		),
		"levels.txt": []byte(
			"level_id,level_index,level_name\n" +
				"L0,-1,Banchina\n" +
				"L1,0,Atrio\n",
		),
		"pathways.txt": []byte(
			"pathway_id,from_stop_id,to_stop_id,pathway_mode,is_bidirectional,length,traversal_time\n" +
				"P1,E1,S1,4,1,30,22\n",
		),
		"stop_times.txt": []byte(
			"trip_id,arrival_time,departure_time,stop_id,stop_sequence\n" +
				"T1,08:15:00,08:15:00,S1,1\n" +
				"T1,08:22:00,08:22:00,S2,2\n" +
				"T1,08:28:00,08:28:00,S5,3\n" +
				"T2,09:05:00,09:05:00,S2,1\n" +
				"T2,09:12:00,09:12:00,S1,2\n" +
				"TM1,25:15:00,25:15:00,S1,1\n",
		),
	}
	return buildTestZipBytes(t, files)
}

func TestParserAndCompactGtfsIndex(t *testing.T) {
	cols := ParseCSVLine(`"Porta ""Nuova""",39,"Via Roma, 10",45.062`)
	if len(cols) != 4 || cols[0] != `Porta "Nuova"` || cols[2] != "Via Roma, 10" {
		t.Fatalf("unexpected ParseCSVLine result: %#v", cols)
	}

	// Verify Latin-1 fallback decoding on legacy ISO-8859-1 bytes ("Nicolò").
	latin1 := []byte{'N', 'i', 'c', 'o', 'l', 0xF2}
	if got := DecodeSmartText(latin1); got != "Nicolò" {
		t.Fatalf("expected Latin-1 fallback to decode 'Nicolò', got %q", got)
	}

	zipBytes := makeRealisticMockGTFSZip(t)
	wanted := make(map[string]struct{}, len(StaticGTFSFiles))
	for _, f := range StaticGTFSFiles {
		wanted[f] = struct{}{}
	}
	extracted, err := ExtractFromZipBytes(zipBytes, wanted)
	if err != nil {
		t.Fatalf("ExtractFromZipBytes failed: %v", err)
	}
	if _, hasStopTimes := extracted["stop_times.txt"]; hasStopTimes {
		t.Fatalf("selective extraction should omit stop_times.txt when not requested")
	}

	idx := BuildCompactGtfsIndex(extracted)
	if idx.AgencyTimezone != "Europe/Rome" {
		t.Fatalf("expected Europe/Rome timezone, got %q", idx.AgencyTimezone)
	}
	if !idx.HasMetroRoutes {
		t.Fatalf("expected HasMetroRoutes=true for route RM1 (route_type=1)")
	}
	if got := idx.Routes["R2"].RouteColor; got != "#FF6600" {
		t.Fatalf("expected normalized color #FF6600, got %q", got)
	}
	if len(idx.Shapes["SH_DENSE"]) != maxShapePoints*2 {
		t.Fatalf("expected dense shape downsampled to %d coords (%d floats), got %d floats", maxShapePoints, maxShapePoints*2, len(idx.Shapes["SH_DENSE"]))
	}

	packed := PackShapeFloat32(idx.Shapes["SH1"])
	unpacked := UnpackShapeFloat32(packed)
	if len(unpacked) != 3 || math.Abs(unpacked[0][0]-45.062) > 1e-4 {
		t.Fatalf("unexpected packed/unpacked shape: %+v", unpacked)
	}

	bboxHits := QueryStopsInBBoxFromIndex(idx, 45.05, 45.08, 7.66, 7.70)
	var hitIDs []string
	for _, h := range bboxHits {
		hitIDs = append(hitIDs, h.StopID)
	}
	slices.Sort(hitIDs)
	if !slices.Equal(hitIDs, []string{"E1", "S1", "S2", "S5"}) {
		t.Fatalf("unexpected bbox hits from grid index: %v", hitIDs)
	}

	pathway := ComputeStationAccessPathway(idx, "S1", 45.0622, 7.6783, "entry")
	if pathway == nil || pathway.DurationSec != 22 || pathway.Source != "gtfs_pathways" {
		t.Fatalf("unexpected pathway result: %+v", pathway)
	}

	dayInfo := GetZonedDayInfo("Europe/Rome", time.Date(2026, 11, 27, 12, 0, 0, 0, time.UTC).UnixMilli())
	if dayInfo.Today != "20261127" || dayInfo.WeekdayIdx != 4 {
		t.Fatalf("unexpected zoned day info: %+v", dayInfo)
	}
	activeFri, okCal := GetActiveServiceIDsForDate(idx, "20261127", 4)
	if !okCal {
		t.Fatalf("expected calendar definitions to be present")
	}
	if _, ok := activeFri["SVC1"]; !ok {
		t.Fatalf("expected SVC1 active on Friday")
	}
}

func TestZipLoaderHTTPRangeHTTP200AndDiskCache(t *testing.T) {
	zipBytes := makeRealisticMockGTFSZip(t)

	// 1. HTTP 206 Range server (like CDN/proxy serving huge GTFS archives).
	var rangeHits atomic.Int32
	rangeSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rangeHits.Add(1)
		rng := r.Header.Get("Range")
		if strings.HasPrefix(rng, "bytes=") {
			spec := strings.TrimPrefix(rng, "bytes=")
			parts := strings.SplitN(spec, "-", 2)
			start, _ := strconv.Atoi(parts[0])
			end := len(zipBytes) - 1
			if parts[1] != "" {
				if parsedEnd, err := strconv.Atoi(parts[1]); err == nil && parsedEnd < end {
					end = parsedEnd
				}
			}
			if start < 0 || start >= len(zipBytes) || end < start {
				w.WriteHeader(http.StatusRequestedRangeNotSatisfiable)
				return
			}
			w.Header().Set("Content-Range", fmt.Sprintf("bytes %d-%d/%d", start, end, len(zipBytes)))
			w.Header().Set("Content-Length", strconv.Itoa(end-start+1))
			w.WriteHeader(http.StatusPartialContent)
			_, _ = w.Write(zipBytes[start : end+1])
			return
		}
		w.Header().Set("Content-Length", strconv.Itoa(len(zipBytes)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(zipBytes)
	}))
	defer rangeSrv.Close()

	// Force Range extraction by setting SmallZipThresholdBytes below mock zip size.
	cacheDir := filepath.Join(t.TempDir(), ".cache", "gtfs")
	rangeLoader := NewZipLoader(ZipLoaderOptions{
		CacheDir:               cacheDir,
		SmallZipThresholdBytes: 1024,
	})
	files, err := rangeLoader.FetchSelectiveZipEntries(context.Background(), rangeSrv.URL+"/feed.zip", StaticGTFSFiles, nil, 10*time.Second)
	if err != nil {
		t.Fatalf("FetchSelectiveZipEntries via Range failed: %v", err)
	}
	if files["stops.txt"] == "" || files["routes.txt"] == "" || files["trips.txt"] == "" {
		t.Fatalf("expected core GTFS files from Range fetch, got keys=%v", len(files))
	}
	if _, ok := files["stop_times.txt"]; ok {
		t.Fatalf("stop_times.txt must not be extracted by selective static fetch")
	}

	var streamedLines int
	err = rangeLoader.StreamZipEntryLines(context.Background(), rangeSrv.URL+"/feed.zip", "stop_times.txt", nil, 10*time.Second, false, func(line string, idx int) bool {
		streamedLines++
		return idx < 2 // verify early abort works cleanly
	})
	if err != nil {
		t.Fatalf("StreamZipEntryLines via Range failed: %v", err)
	}
	if streamedLines != 3 {
		t.Fatalf("expected early abort after 3 lines, got %d", streamedLines)
	}

	// 2. HTTP 200 non-Range server + local disk cache in .cache/gtfs.
	var http200Hits atomic.Int32
	fullSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http200Hits.Add(1)
		w.Header().Set("ETag", `"v1"`)
		w.WriteHeader(http.StatusOK)
		_, _ = io.Copy(w, bytes.NewReader(zipBytes))
	}))
	defer fullSrv.Close()

	diskLoader1 := NewZipLoader(ZipLoaderOptions{
		CacheDir:     cacheDir,
		DiskCacheTTL: time.Hour,
	})
	files200, err := diskLoader1.FetchSelectiveZipEntries(context.Background(), fullSrv.URL+"/static.zip", StaticGTFSFiles, nil, 10*time.Second)
	if err != nil {
		t.Fatalf("FetchSelectiveZipEntries HTTP 200 failed: %v", err)
	}
	if files200["stops.txt"] == "" {
		t.Fatalf("expected stops.txt from HTTP 200 fetch")
	}
	if hits := http200Hits.Load(); hits != 1 {
		t.Fatalf("expected 1 HTTP request on cold cache, got %d", hits)
	}
	if _, statErr := os.Stat(diskLoader1.CacheZipPath(fullSrv.URL + "/static.zip")); statErr != nil {
		t.Fatalf("expected local disk cache zip in .cache/gtfs, stat err: %v", statErr)
	}

	// New loader instance (empty in-memory smallZipCache) must hit the local disk cache without calling HTTP server.
	diskLoader2 := NewZipLoader(ZipLoaderOptions{
		CacheDir:     cacheDir,
		DiskCacheTTL: time.Hour,
	})
	filesCached, err := diskLoader2.FetchSelectiveZipEntries(context.Background(), fullSrv.URL+"/static.zip", StaticGTFSFiles, nil, 10*time.Second)
	if err != nil {
		t.Fatalf("FetchSelectiveZipEntries from disk cache failed: %v", err)
	}
	if filesCached["routes.txt"] == "" {
		t.Fatalf("expected routes.txt from local disk cache")
	}
	if hits := http200Hits.Load(); hits != 1 {
		t.Fatalf("expected disk cache hit to avoid HTTP request, got %d total requests", hits)
	}
}

func TestSQLiteStoreCoreQueriesRTreeFTS5AndStopArrivals(t *testing.T) {
	zipBytes := makeRealisticMockGTFSZip(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Length", strconv.Itoa(len(zipBytes)))
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(zipBytes)
	}))
	defer srv.Close()

	cacheDir := filepath.Join(t.TempDir(), ".cache", "gtfs")
	enabled := true
	loader := NewZipLoader(ZipLoaderOptions{CacheDir: cacheDir})
	store := NewSQLiteStore(SQLiteStoreOptions{
		CacheDir:  cacheDir,
		Enabled:   &enabled,
		ZipLoader: loader,
	})
	defer store.CloseAll()

	feedID := "torino-gtt"
	feedURL := srv.URL + "/gtfs.zip"

	files, err := loader.FetchSelectiveZipEntries(context.Background(), feedURL, StaticGTFSFiles, nil, 10*time.Second)
	if err != nil {
		t.Fatalf("fetch static GTFS: %v", err)
	}
	idx := BuildCompactGtfsIndex(files)
	idx.MetroStopIDs = map[string]struct{}{"S1": {}}

	if err := store.SaveCompactIndex(context.Background(), feedID, feedURL, idx, false); err != nil {
		t.Fatalf("SaveCompactIndex failed: %v", err)
	}
	if !store.HasDatabase(feedID, feedURL) {
		t.Fatalf("expected HasDatabase=true after SaveCompactIndex")
	}

	// Verify R-Tree and FTS5 support in modernc.org/sqlite and document status in test log.
	diag, err := store.GetDiagnostics(feedID)
	if err != nil {
		t.Fatalf("GetDiagnostics failed: %v", err)
	}
	t.Logf("SQLite diagnostics: driver=%s hasRTree=%v hasFTS5=%v cachedStatements=%d",
		diag.Driver, diag.HasRTree, diag.HasFTS, diag.CachedStatements)
	if !diag.HasRTree {
		t.Fatalf("expected modernc.org/sqlite to support R-Tree (`stops_rtree`), got HasRTree=false")
	}
	if !diag.HasFTS {
		t.Fatalf("expected modernc.org/sqlite to support FTS5 (`stops_fts`), got HasFTS=false")
	}

	// Verify all required schema tables exist.
	rawDB, err := sql.Open(sqliteDriverName, filepath.Join(cacheDir, HashURLKey(feedURL), "gtfs.sqlite"))
	if err != nil {
		t.Fatalf("open raw sqlite db: %v", err)
	}
	requiredTables := []string{
		"stops", "stops_rtree", "stops_fts", "routes", "trips",
		"shapes", "stop_times", "calendar", "service_exceptions", "meta",
	}
	for _, tbl := range requiredTables {
		if !sqliteMasterExists(rawDB, "table", tbl) {
			_ = rawDB.Close()
			t.Fatalf("expected schema table %q to exist", tbl)
		}
	}
	_ = rawDB.Close()

	// 1. R-Tree bounding box query.
	bboxStops, err := store.QueryStopsInBBox(feedID, 45.05, 45.08, 7.66, 7.70)
	if err != nil {
		t.Fatalf("QueryStopsInBBox failed: %v", err)
	}
	var bboxIDs []string
	var s1Metro bool
	for _, s := range bboxStops {
		bboxIDs = append(bboxIDs, s.StopID)
		if s.StopID == "S1" {
			s1Metro = s.IsMetro
		}
	}
	slices.Sort(bboxIDs)
	if !slices.Equal(bboxIDs, []string{"E1", "S1", "S2", "S5"}) {
		t.Fatalf("expected R-Tree bbox stops [E1 S1 S2 S5], got %v", bboxIDs)
	}
	if !s1Metro {
		t.Fatalf("expected S1 IsMetro=true")
	}

	// 2. GetStop & GetStopsByIDs.
	stopS1, err := store.GetStop(feedID, "S1")
	if err != nil || stopS1 == nil || stopS1.Meta.Name != "Porta Nuova" || !stopS1.IsMetro {
		t.Fatalf("unexpected GetStop(S1): %+v, err=%v", stopS1, err)
	}
	stopsMap, err := store.GetStopsByIDs(feedID, []string{"S1", "S4"})
	if err != nil || len(stopsMap) != 2 || stopsMap["S4"].Name != "San Nicolò" {
		t.Fatalf("unexpected GetStopsByIDs: %+v, err=%v", stopsMap, err)
	}

	// 3. FTS5 accent-insensitive stop search ("nicolo" -> "San Nicolò", "nuova" -> "Porta Nuova").
	foundStops, err := store.SearchStops(feedID, "nuova", "nuova", 10)
	if err != nil {
		t.Fatalf("SearchStops('nuova') failed: %v", err)
	}
	if len(foundStops) != 1 || foundStops[0].StopID != "S1" || !foundStops[0].IsMetro {
		t.Fatalf("unexpected SearchStops('nuova'): %+v", foundStops)
	}

	foundAccent, err := store.SearchStops(feedID, "nicolo", "nicolo", 10)
	if err != nil {
		t.Fatalf("SearchStops('nicolo') failed: %v", err)
	}
	var accentIDs []string
	for _, s := range foundAccent {
		accentIDs = append(accentIDs, s.StopID)
	}
	if !slices.Contains(accentIDs, "S4") {
		t.Fatalf("expected FTS5 unicode61 remove_diacritics 2 to match S4 ('San Nicolò') for 'nicolo', got %v", accentIDs)
	}

	// 4. Exact-first route ranking ("5" -> ["5", "59", "590"]).
	foundRoutes, err := store.SearchRoutes(feedID, "5", false, 10)
	if err != nil {
		t.Fatalf("SearchRoutes('5') failed: %v", err)
	}
	var shortNames []string
	for _, r := range foundRoutes {
		shortNames = append(shortNames, r.Meta.ShortName)
	}
	if !slices.Equal(shortNames, []string{"5", "59", "590"}) {
		t.Fatalf("expected exact-first route ranking [5 59 590], got %v", shortNames)
	}

	// 5. GetTripContext (exact trip + route fallback + binary shape unpacking).
	tripCtx, err := store.GetTripContext(feedID, "T1", "", "", 0, "")
	if err != nil || tripCtx == nil {
		t.Fatalf("GetTripContext(T1) failed: %v", err)
	}
	if !tripCtx.MatchedExactTrip || tripCtx.RouteMeta == nil || tripCtx.RouteMeta.ShortName != "59" {
		t.Fatalf("unexpected exact trip context: %+v", tripCtx)
	}
	if len(tripCtx.Shape) != 3 || math.Abs(tripCtx.Shape[0][0]-45.062) > 1e-3 {
		t.Fatalf("unexpected trip context shape: %+v", tripCtx.Shape)
	}
	fallbackCtx, err := store.GetTripContext(feedID, "MISSING_TRIP", "R1U", "59U", 0, "")
	if err != nil || fallbackCtx == nil || fallbackCtx.MatchedExactTrip || fallbackCtx.TripID != "T1" {
		t.Fatalf("expected route fallback to resolve T1, got %+v, err=%v", fallbackCtx, err)
	}

	// 6. GetActiveServiceIDs (weekly calendar + calendar_dates exceptions).
	friServices, err := store.GetActiveServiceIDs(feedID, "20261127", 4)
	if err != nil {
		t.Fatalf("GetActiveServiceIDs Friday failed: %v", err)
	}
	if _, ok := friServices["SVC1"]; !ok {
		t.Fatalf("expected SVC1 active on Friday 20261127, got %v", friServices)
	}
	if _, ok := friServices["SVC_WEEKEND"]; ok {
		t.Fatalf("did not expect SVC_WEEKEND active on Friday")
	}

	satServices, err := store.GetActiveServiceIDs(feedID, "20261128", 5)
	if err != nil {
		t.Fatalf("GetActiveServiceIDs Saturday failed: %v", err)
	}
	if _, ok := satServices["SVC_WEEKEND"]; !ok {
		t.Fatalf("expected SVC_WEEKEND active on Saturday 20261128")
	}

	xmasServices, err := store.GetActiveServiceIDs(feedID, "20261225", 4)
	if err != nil {
		t.Fatalf("GetActiveServiceIDs Christmas failed: %v", err)
	}
	if _, ok := xmasServices["SVC1"]; ok {
		t.Fatalf("expected SVC1 removed on 20261225 by exception_type=2")
	}
	if _, ok := xmasServices["SVC_HOLIDAY"]; !ok {
		t.Fatalf("expected SVC_HOLIDAY added on 20261225 by exception_type=1")
	}

	// 7. Stop times indexing + GetTripStopTimes + GetStopArrivals + GetStopsArrivals + GetRoutesByStop.
	if _, err := store.GetTripStopTimes(feedID, "T1"); err != ErrStopTimesNotReady {
		t.Fatalf("expected ErrStopTimesNotReady before indexing stop_times, got %v", err)
	}
	okIndexed, err := store.EnsureStopTimesIndexed(context.Background(), feedID, feedURL, nil, false)
	if err != nil || !okIndexed {
		t.Fatalf("EnsureStopTimesIndexed failed: ok=%v err=%v", okIndexed, err)
	}
	meta, err := store.GetMeta(feedID)
	if err != nil || !meta.StopTimesReady {
		t.Fatalf("expected StopTimesReady=true in meta, got %+v, err=%v", meta, err)
	}

	tripStops, err := store.GetTripStopTimes(feedID, "T1")
	if err != nil {
		t.Fatalf("GetTripStopTimes(T1) failed: %v", err)
	}
	if len(tripStops) != 3 || tripStops[0].StopID != "S1" || tripStops[2].StopID != "S5" {
		t.Fatalf("unexpected GetTripStopTimes(T1): %+v", tripStops)
	}
	if tripStops[0].ArrivalSec == nil || *tripStops[0].ArrivalSec != 8*3600+15*60 {
		t.Fatalf("expected 08:15:00 = 29700s, got %+v", tripStops[0].ArrivalSec)
	}

	arrivalsS1, err := store.GetStopArrivals(feedID, "S1")
	if err != nil {
		t.Fatalf("GetStopArrivals(S1) failed: %v", err)
	}
	if len(arrivalsS1) != 3 {
		t.Fatalf("expected 3 arrivals at S1 (T1, T2, TM1), got %d: %+v", len(arrivalsS1), arrivalsS1)
	}
	if arrivalsS1[0].TripID != "T1" || arrivalsS1[1].TripID != "T2" || arrivalsS1[2].TripID != "TM1" || arrivalsS1[2].Sec != 25*3600+15*60 {
		t.Fatalf("unexpected chronological StopArrivals order/values: %+v", arrivalsS1)
	}

	batchArrivals, err := store.GetStopsArrivals(feedID, []string{"S1", "S2"})
	if err != nil {
		t.Fatalf("GetStopsArrivals failed: %v", err)
	}
	if len(batchArrivals["S1"]) != 3 || batchArrivals["S2"]["T1"].Sequence != 2 {
		t.Fatalf("unexpected GetStopsArrivals result: %+v", batchArrivals)
	}

	routesAtS1, err := store.GetRoutesByStop(feedID, "S1")
	if err != nil {
		t.Fatalf("GetRoutesByStop(S1) failed: %v", err)
	}
	var s1RouteShorts []string
	for _, r := range routesAtS1 {
		s1RouteShorts = append(s1RouteShorts, r.Meta.ShortName)
	}
	if !slices.Equal(s1RouteShorts, []string{"5", "59", "M1"}) {
		t.Fatalf("expected routes [5 59 M1] serving S1, got %v", s1RouteShorts)
	}

	// Verify prepared statement reuse stabilizes quickly.
	for i := 0; i < 20; i++ {
		if _, err := store.QueryStopsInBBox(feedID, 45.05, 45.08, 7.66, 7.70); err != nil {
			t.Fatalf("repeated QueryStopsInBBox failed: %v", err)
		}
	}
	diagAfter, err := store.GetDiagnostics(feedID)
	if err != nil {
		t.Fatalf("GetDiagnostics after queries failed: %v", err)
	}
	if diagAfter.CachedStatements == 0 || diagAfter.CachedStatements > 20 {
		t.Fatalf("expected bounded cached statements count, got %d", diagAfter.CachedStatements)
	}
}

func TestSQLiteStoreGracefulFallbacksWithoutRTreeOrFTS5(t *testing.T) {
	// Verify that even if an external DB lacks stops_rtree and stops_fts,
	// QueryStopsInBBox and SearchStops fall back gracefully to B-Tree and accent-insensitive search.
	cacheDir := filepath.Join(t.TempDir(), ".cache", "gtfs")
	enabled := true
	store := NewSQLiteStore(SQLiteStoreOptions{
		CacheDir: cacheDir,
		Enabled:  &enabled,
	})
	defer store.CloseAll()

	feedID := "legacy-fallback"
	feedURL := "https://example.com/legacy.zip"
	idx := &CompactGtfsIndex{
		Routes: map[string]GtfsRouteMeta{
			"R1": {ShortName: "10", LongName: "Linea Dieci"},
		},
		Stops: map[string]GtfsStopMeta{
			"S1": {Name: "Porta Nuova", Code: "39", Lat: 45.062, Lon: 7.678},
			"S4": {Name: "San Nicolò", Code: "41", Lat: 45.200, Lon: 7.800},
		},
		Trips: map[string]GtfsTripMeta{
			"T1": {RouteID: "R1", Headsign: "Centro", DirectionID: 0},
		},
		AgencyTimezone: "Europe/Rome",
	}

	if err := store.SaveCompactIndex(context.Background(), feedID, feedURL, idx, false); err != nil {
		t.Fatalf("SaveCompactIndex failed: %v", err)
	}
	store.CloseAll()

	// Drop stops_rtree and stops_fts manually to simulate a driver/DB without virtual tables.
	dbFile := filepath.Join(cacheDir, HashURLKey(feedURL), "gtfs.sqlite")
	rawDB, err := sql.Open(sqliteDriverName, dbFile)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	if _, err := rawDB.Exec("DROP TABLE IF EXISTS stops_rtree; DROP TABLE IF EXISTS stops_fts;"); err != nil {
		_ = rawDB.Close()
		t.Fatalf("drop virtual tables: %v", err)
	}
	_ = rawDB.Close()

	// Force fallback path by ensuring stops_fts is not recreated (we test B-Tree path directly via HasRTree=false).
	ent, err := store.getEntry(feedID, feedURL)
	if err != nil {
		t.Fatalf("getEntry failed: %v", err)
	}
	if ent.hasRtree {
		t.Fatalf("expected hasRtree=false after dropping stops_rtree")
	}

	// Simulate FTS disabled on the open entry to verify non-FTS SearchStops fallback.
	ent.rwMu.Lock()
	ent.hasFts = false
	ent.rwMu.Unlock()

	bboxHits, err := store.QueryStopsInBBox(feedID, 45.05, 45.08, 7.66, 7.70)
	if err != nil || len(bboxHits) != 1 || bboxHits[0].StopID != "S1" {
		t.Fatalf("expected B-Tree fallback bbox query to return [S1], got %+v, err=%v", bboxHits, err)
	}

	accentHits, err := store.SearchStops(feedID, "nicolo", "nicolo", 10)
	if err != nil || len(accentHits) != 1 || accentHits[0].StopID != "S4" {
		t.Fatalf("expected non-FTS fallback search to return [S4] for 'nicolo', got %+v, err=%v", accentHits, err)
	}
}

func TestSQLiteStoreLRUPoolCap12AndCleanup(t *testing.T) {
	cacheDir := filepath.Join(t.TempDir(), ".cache", "gtfs")
	enabled := true
	// Omit MaxOpenDBs to verify default maxOpenDbs = 12.
	store := NewSQLiteStore(SQLiteStoreOptions{
		CacheDir: cacheDir,
		Enabled:  &enabled,
	})
	defer store.CloseAll()

	if store.maxOpenDBs != 12 {
		t.Fatalf("expected default maxOpenDBs = 12, got %d", store.maxOpenDBs)
	}

	for i := 1; i <= 14; i++ {
		fid := fmt.Sprintf("feed-%02d", i)
		furl := fmt.Sprintf("https://example.com/%s.zip", fid)
		idx := &CompactGtfsIndex{
			Routes: map[string]GtfsRouteMeta{
				"R1": {ShortName: fmt.Sprintf("%d", i), LongName: "Test Route"},
			},
			Stops: map[string]GtfsStopMeta{
				"S1": {Name: fmt.Sprintf("Stop %d", i), Lat: 45.0 + float64(i)*0.01, Lon: 7.6},
			},
			Trips: map[string]GtfsTripMeta{
				"T1": {RouteID: "R1", Headsign: "Dest", DirectionID: 0},
			},
		}
		if err := store.SaveCompactIndex(context.Background(), fid, furl, idx, false); err != nil {
			t.Fatalf("SaveCompactIndex(%s): %v", fid, err)
		}
		if _, err := store.GetStop(fid, "S1"); err != nil {
			t.Fatalf("GetStop(%s): %v", fid, err)
		}
	}

	if got := store.OpenDBCount(); got != 12 {
		t.Fatalf("expected LRU open DB pool capped at 12, got %d", got)
	}

	// Accessing an evicted DB (feed-01) reopens it cleanly while keeping pool <= 12.
	st, err := store.GetStop("feed-01", "S1")
	if err != nil || st == nil || st.Meta.Name != "Stop 1" {
		t.Fatalf("expected evicted feed-01 to reopen transparently, got %+v, err=%v", st, err)
	}
	if got := store.OpenDBCount(); got != 12 {
		t.Fatalf("expected LRU open DB pool to remain 12, got %d", got)
	}

	// Verify CleanupObsoleteFiles removes stale .tmp_* artifacts without touching gtfs.sqlite.
	staleTmp := filepath.Join(cacheDir, "gtfs.sqlite.tmp_999_1")
	if err := os.WriteFile(staleTmp, []byte("stale"), 0o644); err != nil {
		t.Fatalf("write stale tmp file: %v", err)
	}
	cleaned := store.CleanupObsoleteFiles()
	if cleaned != 1 {
		t.Fatalf("expected CleanupObsoleteFiles to clean 1 file, got %d", cleaned)
	}
	if !store.HasDatabase("feed-01", "https://example.com/feed-01.zip") {
		t.Fatalf("expected real feed database to remain intact after cleanup")
	}
}

func TestSQLiteStoreConcurrentAccess(t *testing.T) {
	zipBytes := makeRealisticMockGTFSZip(t)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write(zipBytes)
	}))
	defer srv.Close()

	cacheDir := filepath.Join(t.TempDir(), ".cache", "gtfs")
	enabled := true
	store := NewSQLiteStore(SQLiteStoreOptions{
		CacheDir: cacheDir,
		Enabled:  &enabled,
	})
	defer store.CloseAll()

	feedID := "concurrent-feed"
	feedURL := srv.URL + "/gtfs.zip"
	files, err := store.zipLoader.FetchSelectiveZipEntries(context.Background(), feedURL, StaticGTFSFiles, nil, 10*time.Second)
	if err != nil {
		t.Fatalf("FetchSelectiveZipEntries: %v", err)
	}
	idx := BuildCompactGtfsIndex(files)
	if err := store.SaveCompactIndex(context.Background(), feedID, feedURL, idx, false); err != nil {
		t.Fatalf("SaveCompactIndex: %v", err)
	}

	const workers = 8
	errCh := make(chan error, workers*2)
	for i := 0; i < workers; i++ {
		go func() {
			ok, iErr := store.EnsureStopTimesIndexed(context.Background(), feedID, feedURL, nil, false)
			if iErr != nil || !ok {
				errCh <- fmt.Errorf("EnsureStopTimesIndexed ok=%v err=%v", ok, iErr)
				return
			}
			errCh <- nil
		}()
		go func() {
			if _, qErr := store.QueryStopsInBBox(feedID, 45.05, 45.08, 7.66, 7.70); qErr != nil {
				errCh <- fmt.Errorf("QueryStopsInBBox: %w", qErr)
				return
			}
			if _, sErr := store.SearchStops(feedID, "nicolo", "nicolo", 5); sErr != nil {
				errCh <- fmt.Errorf("SearchStops: %w", sErr)
				return
			}
			errCh <- nil
		}()
	}
	for i := 0; i < workers*2; i++ {
		if e := <-errCh; e != nil {
			t.Fatal(e)
		}
	}
	arr, err := store.GetStopArrivals(feedID, "S1")
	if err != nil || len(arr) != 3 {
		t.Fatalf("expected 3 arrivals after concurrent indexing, got %d, err=%v", len(arr), err)
	}
}
