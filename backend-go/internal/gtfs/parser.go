package gtfs

import (
	"encoding/binary"
	"math"
	"sort"
	"strconv"
	"strings"
	"time"
	_ "time/tzdata"
	"unicode/utf8"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	stopGridStepDeg   = 0.05
	stopGridLonStride = 7200 // 360 / 0.05
	maxShapePoints    = 450
)

// StaticGTFSFiles lists the static GTFS text files extracted by selective ZIP loading.
var StaticGTFSFiles = []string{
	"agency.txt",
	"calendar.txt",
	"calendar_dates.txt",
	"routes.txt",
	"stops.txt",
	"trips.txt",
	"shapes.txt",
	"levels.txt",
	"pathways.txt",
}

// PriorityPrewarmFeedIDs lists priority feeds warmed first during startup and nightly batch runs.
var PriorityPrewarmFeedIDs = []string{
	"torino-gtt",
	"roma-atac",
	"italia-trenitalia",
	"milano-atm",
	"europa-flixbus",
}

// GtfsRouteMeta holds parsed static metadata for a GTFS route.
type GtfsRouteMeta struct {
	ShortName  string
	LongName   string
	RouteType  *int
	RouteColor string
}

// GtfsStopMeta holds parsed static metadata for a GTFS stop or station.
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

// GtfsLevelMeta holds parsed metadata from GTFS levels.txt.
type GtfsLevelMeta struct {
	Index int
	Name  string
}

// GtfsPathwayEdge represents a directed indoor pathway edge between two GTFS stop/node IDs.
type GtfsPathwayEdge struct {
	ToStopID         string
	Mode             int
	TraversalTimeSec int
	LengthM          *float64
	StairCount       *int
	IsBidirectional  bool
}

// PathwayRouteResult describes a shortest indoor pathway route computed over GTFS pathways.txt.
type PathwayRouteResult struct {
	DurationSec    int
	DistanceMeters int
	Modes          []int
	FromNodeID     string
	ToNodeID       string
	Source         string
}

// GtfsTripMeta holds parsed static metadata for a GTFS trip.
type GtfsTripMeta struct {
	RouteID     string
	Headsign    string
	ShapeID     string
	DirectionID int
	ServiceID   string
}

// GtfsCalendarEntry holds weekly service flags and inclusive date bounds (YYYYMMDD).
type GtfsCalendarEntry struct {
	Days      [7]bool // 0=Mon .. 6=Sun
	StartDate string  // YYYYMMDD
	EndDate   string  // YYYYMMDD
}

// GtfsCalendarDateEntry holds a calendar_dates.txt service exception (1=added, 2=removed).
type GtfsCalendarDateEntry struct {
	Date          string // YYYYMMDD
	ExceptionType int
}

// StopEntry pairs a stop_id with its parsed metadata for spatial queries.
type StopEntry struct {
	StopID string
	Meta   GtfsStopMeta
}

// CompactGtfsIndex stores parsed static GTFS tables with packed Float32 shapes and a 0.05-deg stop grid.
type CompactGtfsIndex struct {
	Routes             map[string]GtfsRouteMeta
	Stops              map[string]GtfsStopMeta
	Trips              map[string]GtfsTripMeta
	RouteFallbackTrips map[string]GtfsTripMeta
	Shapes             map[string][]float32 // interleaved [lat0, lon0, lat1, lon1, ...]
	AgencyTimezone     string
	Calendar           map[string]GtfsCalendarEntry
	CalendarDates      map[string][]GtfsCalendarDateEntry
	MetroStopIDs       map[string]struct{}
	HasMetroRoutes     bool
	Levels             map[string]GtfsLevelMeta
	Pathways           map[string][]GtfsPathwayEdge
	StationEntrances   map[string][]string
	StopGrid           map[int][]string
	CreatedAt          int64
}

// ZonedDayInfo provides today/yesterday/tomorrow YYYYMMDD keys, weekday indices (0=Mon..6=Sun),
// and local midnight Unix millisecond boundaries in the agency timezone.
type ZonedDayInfo struct {
	Today                    string
	Yesterday                string
	Tomorrow                 string
	WeekdayIdx               int
	YesterdayWeekdayIdx      int
	TomorrowWeekdayIdx       int
	MidnightEpochMs          int64
	YesterdayMidnightEpochMs int64
	TomorrowMidnightEpochMs  int64
}

// DecodeSmartText decodes raw bytes as UTF-8 when valid without replacement characters,
// falling back to ISO-8859-1 (Latin-1) for legacy European GTFS feeds.
func DecodeSmartText(data []byte) string {
	if utf8.Valid(data) && !strings.ContainsRune(string(data), '\uFFFD') {
		return string(data)
	}
	var b strings.Builder
	b.Grow(len(data))
	for _, ch := range data {
		b.WriteRune(rune(ch))
	}
	return b.String()
}

// ParseCSVLine parses one CSV line following GTFS permissive quote-escaping rules.
func ParseCSVLine(line string) []string {
	fields := make([]string, 0, 8)
	var current strings.Builder
	inQuotes := false

	for i := 0; i < len(line); i++ {
		ch := line[i]
		if inQuotes {
			if ch == '"' {
				if i+1 < len(line) && line[i+1] == '"' {
					current.WriteByte('"')
					i++
				} else {
					inQuotes = false
				}
			} else {
				current.WriteByte(ch)
			}
		} else if ch == '"' {
			inQuotes = true
		} else if ch == ',' {
			fields = append(fields, current.String())
			current.Reset()
		} else {
			current.WriteByte(ch)
		}
	}
	fields = append(fields, current.String())
	return fields
}

// ForEachCSVRow iterates non-empty CSV rows in csvText, passing the header column index map and row fields.
func ForEachCSVRow(csvText string, onRow func(headers map[string]int, row []string)) {
	if csvText == "" {
		return
	}
	cleaned := strings.TrimPrefix(csvText, "\uFEFF")

	var headerMap map[string]int
	lineStart := 0
	n := len(cleaned)
	for i := 0; i <= n; i++ {
		if i == n || cleaned[i] == '\n' {
			lineEnd := i
			if lineEnd > lineStart && cleaned[lineEnd-1] == '\r' {
				lineEnd--
			}
			if lineEnd > lineStart {
				cols := ParseCSVLine(cleaned[lineStart:lineEnd])
				if headerMap == nil {
					headerMap = make(map[string]int, len(cols))
					for idx, h := range cols {
						headerMap[strings.TrimSpace(h)] = idx
					}
				} else {
					onRow(headerMap, cols)
				}
			}
			lineStart = i + 1
		}
	}
}

func getCSVCol(headers map[string]int, row []string, name string) string {
	idx, ok := headers[name]
	if !ok || idx < 0 || idx >= len(row) {
		return ""
	}
	return strings.TrimSpace(row[idx])
}

func parseOptionalInt(raw string) *int {
	if raw == "" {
		return nil
	}
	v, err := strconv.Atoi(raw)
	if err != nil {
		return nil
	}
	return &v
}

func parseHexColor6(raw string) string {
	c := strings.TrimPrefix(raw, "#")
	if len(c) != 6 {
		return ""
	}
	for i := 0; i < 6; i++ {
		ch := c[i]
		isHex := (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F')
		if !isHex {
			return ""
		}
	}
	return "#" + c
}

// ParseGtfsClockToSec converts GTFS "HH:MM:SS" (including >= 24:00:00 post-midnight trips) to seconds.
func ParseGtfsClockToSec(raw string) (int, bool) {
	parts := strings.Split(strings.TrimSpace(raw), ":")
	if len(parts) != 3 {
		return 0, false
	}
	h, errH := strconv.Atoi(parts[0])
	m, errM := strconv.Atoi(parts[1])
	s, errS := strconv.Atoi(parts[2])
	if errH != nil || errM != nil || errS != nil || h < 0 || m < 0 || s < 0 {
		return 0, false
	}
	return h*3600 + m*60 + s, true
}

// PackShapeFloat32 packs interleaved [lat0, lon0, lat1, lon1, ...] float32 values into little-endian bytes.
func PackShapeFloat32(coords []float32) []byte {
	buf := make([]byte, len(coords)*4)
	for i, v := range coords {
		binary.LittleEndian.PutUint32(buf[i*4:], math.Float32bits(v))
	}
	return buf
}

// UnpackShapeFloat32Slice decodes little-endian binary Float32 shape bytes into []float32.
func UnpackShapeFloat32Slice(blob []byte) []float32 {
	count := len(blob) / 4
	if count == 0 {
		return nil
	}
	out := make([]float32, count)
	for i := 0; i < count; i++ {
		out[i] = math.Float32frombits(binary.LittleEndian.Uint32(blob[i*4:]))
	}
	return out
}

// UnpackShapeFloat32 decodes little-endian binary Float32 shape bytes into [][2]float64 CoordPairs.
func UnpackShapeFloat32(blob []byte) []models.CoordPair {
	pairs := len(blob) / 8
	if pairs == 0 {
		return nil
	}
	out := make([]models.CoordPair, pairs)
	for i := 0; i < pairs; i++ {
		lat := float64(math.Float32frombits(binary.LittleEndian.Uint32(blob[i*8:])))
		lon := float64(math.Float32frombits(binary.LittleEndian.Uint32(blob[i*8+4:])))
		out[i] = models.CoordPair{lat, lon}
	}
	return out
}

func stopGridCellKey(lat, lon float64) int {
	latIdx := int(math.Floor((geo.Clamp(lat, -90, 89.999999) + 90.0) / stopGridStepDeg))
	lonIdx := int(math.Floor((geo.Clamp(lon, -180, 179.999999) + 180.0) / stopGridStepDeg))
	return latIdx*stopGridLonStride + lonIdx
}

// QueryStopsInBBoxFromIndex returns all stops inside the bounding box using the 0.05-degree grid when beneficial.
func QueryStopsInBBoxFromIndex(idx *CompactGtfsIndex, minLat, maxLat, minLon, maxLon float64) []StopEntry {
	if idx == nil || len(idx.Stops) == 0 {
		return nil
	}
	if minLat > maxLat {
		minLat, maxLat = maxLat, minLat
	}
	if minLon > maxLon {
		minLon, maxLon = maxLon, minLon
	}

	out := make([]StopEntry, 0, 64)
	if len(idx.StopGrid) == 0 || maxLat-minLat > 2.5 || maxLon-minLon > 2.5 {
		for stopID, meta := range idx.Stops {
			if meta.Lat >= minLat && meta.Lat <= maxLat && meta.Lon >= minLon && meta.Lon <= maxLon {
				out = append(out, StopEntry{StopID: stopID, Meta: meta})
			}
		}
		return out
	}

	latStart := int(math.Floor((geo.Clamp(minLat, -90, 89.999999) + 90.0) / stopGridStepDeg))
	latEnd := int(math.Floor((geo.Clamp(maxLat, -90, 89.999999) + 90.0) / stopGridStepDeg))
	lonStart := int(math.Floor((geo.Clamp(minLon, -180, 179.999999) + 180.0) / stopGridStepDeg))
	lonEnd := int(math.Floor((geo.Clamp(maxLon, -180, 179.999999) + 180.0) / stopGridStepDeg))

	for la := latStart; la <= latEnd; la++ {
		rowBase := la * stopGridLonStride
		for lo := lonStart; lo <= lonEnd; lo++ {
			ids := idx.StopGrid[rowBase+lo]
			for _, stopID := range ids {
				meta, ok := idx.Stops[stopID]
				if ok && meta.Lat >= minLat && meta.Lat <= maxLat && meta.Lon >= minLon && meta.Lon <= maxLon {
					out = append(out, StopEntry{StopID: stopID, Meta: meta})
				}
			}
		}
	}
	return out
}

// BuildCompactGtfsIndex parses extracted GTFS static text files into a compact memory index.
func BuildCompactGtfsIndex(files map[string]string) *CompactGtfsIndex {
	routes := make(map[string]GtfsRouteMeta)
	stops := make(map[string]GtfsStopMeta)
	trips := make(map[string]GtfsTripMeta)
	routeFallbackTrips := make(map[string]GtfsTripMeta)

	var agencyTimezone string
	ForEachCSVRow(files["agency.txt"], func(h map[string]int, row []string) {
		if agencyTimezone != "" {
			return
		}
		if tz := getCSVCol(h, row, "agency_timezone"); tz != "" {
			agencyTimezone = tz
		}
	})

	hasMetroRoutes := false
	ForEachCSVRow(files["routes.txt"], func(h map[string]int, row []string) {
		id := getCSVCol(h, row, "route_id")
		if id == "" {
			return
		}
		rt := parseOptionalInt(getCSVCol(h, row, "route_type"))
		if rt != nil && (*rt == 1 || *rt == 401 || *rt == 402) {
			hasMetroRoutes = true
		}
		routes[id] = GtfsRouteMeta{
			ShortName:  getCSVCol(h, row, "route_short_name"),
			LongName:   getCSVCol(h, row, "route_long_name"),
			RouteType:  rt,
			RouteColor: parseHexColor6(getCSVCol(h, row, "route_color")),
		}
	})

	ForEachCSVRow(files["stops.txt"], func(h map[string]int, row []string) {
		id := getCSVCol(h, row, "stop_id")
		lat, errLat := strconv.ParseFloat(getCSVCol(h, row, "stop_lat"), 64)
		lon, errLon := strconv.ParseFloat(getCSVCol(h, row, "stop_lon"), 64)
		if id == "" || errLat != nil || errLon != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			return
		}
		name := getCSVCol(h, row, "stop_name")
		if name == "" {
			name = id
		}
		stops[id] = GtfsStopMeta{
			Name:          name,
			Code:          getCSVCol(h, row, "stop_code"),
			Desc:          getCSVCol(h, row, "stop_desc"),
			Lat:           lat,
			Lon:           lon,
			LocationType:  parseOptionalInt(getCSVCol(h, row, "location_type")),
			ParentStation: getCSVCol(h, row, "parent_station"),
			PlatformCode:  getCSVCol(h, row, "platform_code"),
			LevelID:       getCSVCol(h, row, "level_id"),
		}
	})

	setFallbackIfBetter := func(key string, meta GtfsTripMeta) {
		existing, ok := routeFallbackTrips[key]
		if !ok || (existing.ShapeID == "" && meta.ShapeID != "") {
			routeFallbackTrips[key] = meta
		}
	}

	ForEachCSVRow(files["trips.txt"], func(h map[string]int, row []string) {
		tripID := getCSVCol(h, row, "trip_id")
		routeID := getCSVCol(h, row, "route_id")
		if tripID == "" || routeID == "" {
			return
		}
		dirID := 0
		if rawDir := getCSVCol(h, row, "direction_id"); rawDir != "" {
			if parsed, err := strconv.Atoi(rawDir); err == nil {
				dirID = parsed
			}
		}
		meta := GtfsTripMeta{
			RouteID:     routeID,
			Headsign:    getCSVCol(h, row, "trip_headsign"),
			ShapeID:     getCSVCol(h, row, "shape_id"),
			DirectionID: dirID,
			ServiceID:   getCSVCol(h, row, "service_id"),
		}
		trips[tripID] = meta

		setFallbackIfBetter(routeID+":"+strconv.Itoa(dirID), meta)
		setFallbackIfBetter(routeID, meta)

		if rMeta, ok := routes[routeID]; ok {
			shortUpper := strings.ToUpper(strings.TrimSpace(rMeta.ShortName))
			if shortUpper != "" {
				setFallbackIfBetter("sn:"+shortUpper+":"+strconv.Itoa(dirID), meta)
				setFallbackIfBetter("sn:"+shortUpper, meta)
			}
		}
	})

	type rawShapePt struct {
		seq int
		lat float64
		lon float64
	}
	rawShapes := make(map[string][]rawShapePt)
	ForEachCSVRow(files["shapes.txt"], func(h map[string]int, row []string) {
		shapeID := getCSVCol(h, row, "shape_id")
		if shapeID == "" {
			return
		}
		lat, errLat := strconv.ParseFloat(getCSVCol(h, row, "shape_pt_lat"), 64)
		lon, errLon := strconv.ParseFloat(getCSVCol(h, row, "shape_pt_lon"), 64)
		if errLat != nil || errLon != nil || !geo.IsFinite(lat) || !geo.IsFinite(lon) {
			return
		}
		seq := 0
		if rawSeq := getCSVCol(h, row, "shape_pt_sequence"); rawSeq != "" {
			if parsed, err := strconv.Atoi(rawSeq); err == nil {
				seq = parsed
			}
		}
		rawShapes[shapeID] = append(rawShapes[shapeID], rawShapePt{seq: seq, lat: lat, lon: lon})
	})

	shapes := make(map[string][]float32, len(rawShapes))
	for shapeID, pts := range rawShapes {
		sort.SliceStable(pts, func(i, j int) bool {
			return pts[i].seq < pts[j].seq
		})
		sampled := pts
		if len(pts) > maxShapePoints {
			sampled = make([]rawShapePt, maxShapePoints)
			for i := 0; i < maxShapePoints; i++ {
				if i == maxShapePoints-1 {
					sampled[i] = pts[len(pts)-1]
				} else {
					sampled[i] = pts[(i*len(pts))/maxShapePoints]
				}
			}
		}
		flat := make([]float32, len(sampled)*2)
		for i, pt := range sampled {
			flat[i*2] = float32(pt.lat)
			flat[i*2+1] = float32(pt.lon)
		}
		shapes[shapeID] = flat
	}
	rawShapes = nil

	calendar := make(map[string]GtfsCalendarEntry)
	ForEachCSVRow(files["calendar.txt"], func(h map[string]int, row []string) {
		sid := getCSVCol(h, row, "service_id")
		if sid == "" {
			return
		}
		calendar[sid] = GtfsCalendarEntry{
			Days: [7]bool{
				getCSVCol(h, row, "monday") == "1",
				getCSVCol(h, row, "tuesday") == "1",
				getCSVCol(h, row, "wednesday") == "1",
				getCSVCol(h, row, "thursday") == "1",
				getCSVCol(h, row, "friday") == "1",
				getCSVCol(h, row, "saturday") == "1",
				getCSVCol(h, row, "sunday") == "1",
			},
			StartDate: getCSVCol(h, row, "start_date"),
			EndDate:   getCSVCol(h, row, "end_date"),
		}
	})

	calendarDates := make(map[string][]GtfsCalendarDateEntry)
	ForEachCSVRow(files["calendar_dates.txt"], func(h map[string]int, row []string) {
		sid := getCSVCol(h, row, "service_id")
		date := getCSVCol(h, row, "date")
		if sid == "" || date == "" {
			return
		}
		ex := 0
		if rawEx := getCSVCol(h, row, "exception_type"); rawEx != "" {
			if parsed, err := strconv.Atoi(rawEx); err == nil {
				ex = parsed
			}
		}
		calendarDates[sid] = append(calendarDates[sid], GtfsCalendarDateEntry{
			Date:          date,
			ExceptionType: ex,
		})
	})

	levels := make(map[string]GtfsLevelMeta)
	ForEachCSVRow(files["levels.txt"], func(h map[string]int, row []string) {
		levelID := getCSVCol(h, row, "level_id")
		rawIdx := getCSVCol(h, row, "level_index")
		if levelID == "" || rawIdx == "" {
			return
		}
		levelIdx, err := strconv.Atoi(rawIdx)
		if err != nil {
			return
		}
		levels[levelID] = GtfsLevelMeta{
			Index: levelIdx,
			Name:  getCSVCol(h, row, "level_name"),
		}
	})

	pathways := make(map[string][]GtfsPathwayEdge)
	ForEachCSVRow(files["pathways.txt"], func(h map[string]int, row []string) {
		fromStopID := getCSVCol(h, row, "from_stop_id")
		toStopID := getCSVCol(h, row, "to_stop_id")
		if fromStopID == "" || toStopID == "" || fromStopID == toStopID {
			return
		}
		mode := 1
		if rawMode := getCSVCol(h, row, "pathway_mode"); rawMode != "" {
			if parsed, err := strconv.Atoi(rawMode); err == nil && parsed >= 1 && parsed <= 7 {
				mode = parsed
			}
		}
		isBidirectional := getCSVCol(h, row, "is_bidirectional") == "1"

		var lengthM *float64
		if rawLen := getCSVCol(h, row, "length"); rawLen != "" {
			if v, err := strconv.ParseFloat(rawLen, 64); err == nil && geo.IsFinite(v) && v > 0 {
				lengthM = &v
			}
		}
		var stairCount *int
		if rawStairs := getCSVCol(h, row, "stair_count"); rawStairs != "" {
			if v, err := strconv.Atoi(rawStairs); err == nil && v > 0 {
				stairCount = &v
			}
		}

		var traversalTimeSec int
		if rawTime := getCSVCol(h, row, "traversal_time"); rawTime != "" {
			if v, err := strconv.ParseFloat(rawTime, 64); err == nil && geo.IsFinite(v) && v > 0 {
				traversalTimeSec = int(math.Round(v))
			}
		}
		if traversalTimeSec == 0 {
			if lengthM != nil {
				speedMps := 1.25
				switch mode {
				case 2:
					speedMps = 0.65
				case 3:
					speedMps = 1.55
				case 4:
					speedMps = 0.75
				}
				extra := 0
				if stairCount != nil {
					extra = int(math.Round(float64(*stairCount) * 0.9))
				}
				calc := int(math.Round(*lengthM/speedMps)) + extra
				if calc < 5 {
					calc = 5
				}
				traversalTimeSec = calc
			} else {
				levelDelta := 1
				fromStop, okFrom := stops[fromStopID]
				toStop, okTo := stops[toStopID]
				if okFrom && okTo && fromStop.LevelID != "" && toStop.LevelID != "" {
					fromLvl, okL1 := levels[fromStop.LevelID]
					toLvl, okL2 := levels[toStop.LevelID]
					if okL1 && okL2 {
						diff := fromLvl.Index - toLvl.Index
						if diff < 0 {
							diff = -diff
						}
						if diff > 1 {
							levelDelta = diff
						}
					}
				}
				switch mode {
				case 5:
					traversalTimeSec = 25 + levelDelta*12
				case 4:
					traversalTimeSec = 18 * levelDelta
				case 2:
					if stairCount != nil {
						calc := int(math.Round(float64(*stairCount) * 1.1))
						if calc < 10 {
							calc = 10
						}
						traversalTimeSec = calc
					} else {
						traversalTimeSec = 22 * levelDelta
					}
				case 6:
					traversalTimeSec = 10
				case 7:
					traversalTimeSec = 6
				default:
					traversalTimeSec = 18
				}
			}
		}

		pathways[fromStopID] = append(pathways[fromStopID], GtfsPathwayEdge{
			ToStopID:         toStopID,
			Mode:             mode,
			TraversalTimeSec: traversalTimeSec,
			LengthM:          lengthM,
			StairCount:       stairCount,
			IsBidirectional:  isBidirectional,
		})
		if isBidirectional {
			pathways[toStopID] = append(pathways[toStopID], GtfsPathwayEdge{
				ToStopID:         fromStopID,
				Mode:             mode,
				TraversalTimeSec: traversalTimeSec,
				LengthM:          lengthM,
				StairCount:       stairCount,
				IsBidirectional:  isBidirectional,
			})
		}
	})

	stationEntrances := make(map[string][]string)
	if len(pathways) > 0 {
		for stopID, sm := range stops {
			if sm.LocationType != nil && *sm.LocationType == 2 && sm.ParentStation != "" && len(pathways[stopID]) > 0 {
				stationEntrances[sm.ParentStation] = append(stationEntrances[sm.ParentStation], stopID)
			}
		}
	}

	stopGrid := make(map[int][]string)
	for stopID, sm := range stops {
		k := stopGridCellKey(sm.Lat, sm.Lon)
		stopGrid[k] = append(stopGrid[k], stopID)
	}

	if len(calendar) == 0 {
		calendar = nil
	}
	if len(calendarDates) == 0 {
		calendarDates = nil
	}
	if len(levels) == 0 {
		levels = nil
	}
	if len(pathways) == 0 {
		pathways = nil
	}
	if len(stationEntrances) == 0 {
		stationEntrances = nil
	}
	if len(stopGrid) == 0 {
		stopGrid = nil
	}

	return &CompactGtfsIndex{
		Routes:             routes,
		Stops:              stops,
		Trips:              trips,
		RouteFallbackTrips: routeFallbackTrips,
		Shapes:             shapes,
		AgencyTimezone:     agencyTimezone,
		Calendar:           calendar,
		CalendarDates:      calendarDates,
		HasMetroRoutes:     hasMetroRoutes,
		Levels:             levels,
		Pathways:           pathways,
		StationEntrances:   stationEntrances,
		StopGrid:           stopGrid,
		CreatedAt:          time.Now().UnixMilli(),
	}
}

func getTzParts(loc *time.Location, epochMs int64) (yyyymmdd string, weekdayIdx int, secOfDay int) {
	t := time.UnixMilli(epochMs).In(loc)
	yyyymmdd = t.Format("20060102")
	// time.Weekday: Sun=0, Mon=1..Sat=6 -> 0=Mon..6=Sun
	weekdayIdx = (int(t.Weekday()) + 6) % 7
	secOfDay = t.Hour()*3600 + t.Minute()*60 + t.Second()
	return yyyymmdd, weekdayIdx, secOfDay
}

// GetZonedDayInfo returns yesterday/today/tomorrow YYYYMMDD dates and midnight boundaries in timeZone.
func GetZonedDayInfo(timeZone string, nowMs int64) ZonedDayInfo {
	if strings.TrimSpace(timeZone) == "" {
		timeZone = "Europe/Rome"
	}
	if nowMs <= 0 {
		nowMs = time.Now().UnixMilli()
	}
	loc, err := time.LoadLocation(timeZone)
	if err != nil {
		loc = time.FixedZone("UTC+1", 3600)
	}

	today, wd, secOfDay := getTzParts(loc, nowMs)
	midnightMs := nowMs - int64(secOfDay)*1000
	yestDay, yestWd, yestSec := getTzParts(loc, midnightMs-12*3600_000)
	yestMidnightMs := midnightMs - 12*3600_000 - int64(yestSec)*1000
	tomDay, tomWd, tomSec := getTzParts(loc, midnightMs+36*3600_000)
	tomMidnightMs := midnightMs + 36*3600_000 - int64(tomSec)*1000

	return ZonedDayInfo{
		Today:                    today,
		Yesterday:                yestDay,
		Tomorrow:                 tomDay,
		WeekdayIdx:               wd,
		YesterdayWeekdayIdx:      yestWd,
		TomorrowWeekdayIdx:       tomWd,
		MidnightEpochMs:          midnightMs,
		YesterdayMidnightEpochMs: yestMidnightMs,
		TomorrowMidnightEpochMs:  tomMidnightMs,
	}
}

// GetActiveServiceIDsForDate returns active service_ids for YYYYMMDD + weekdayIdx (0=Mon..6=Sun),
// and a boolean indicating whether the feed contained calendar/calendar_dates definitions.
func GetActiveServiceIDsForDate(idx *CompactGtfsIndex, yyyymmdd string, weekdayIdx int) (map[string]struct{}, bool) {
	if idx == nil {
		return nil, false
	}
	hasCal := len(idx.Calendar) > 0
	hasDates := len(idx.CalendarDates) > 0
	if !hasCal && !hasDates {
		return nil, false
	}

	active := make(map[string]struct{})
	if weekdayIdx >= 0 && weekdayIdx < 7 {
		for sid, c := range idx.Calendar {
			if yyyymmdd >= c.StartDate && yyyymmdd <= c.EndDate && c.Days[weekdayIdx] {
				active[sid] = struct{}{}
			}
		}
	}
	for sid, list := range idx.CalendarDates {
		for _, item := range list {
			if item.Date != yyyymmdd {
				continue
			}
			if item.ExceptionType == 1 {
				active[sid] = struct{}{}
			} else if item.ExceptionType == 2 {
				delete(active, sid)
			}
		}
	}
	return active, true
}

// ComputeGtfsPathwayTime finds the fastest indoor pathway between two GTFS stop/node IDs using Dijkstra.
func ComputeGtfsPathwayTime(idx *CompactGtfsIndex, fromStopID, toStopID string) *PathwayRouteResult {
	if idx == nil || len(idx.Pathways) == 0 || fromStopID == "" || toStopID == "" || fromStopID == toStopID {
		return nil
	}

	dist := map[string]int{fromStopID: 0}
	distM := map[string]float64{fromStopID: 0}
	type prevInfo struct {
		from string
		mode int
	}
	prevEdge := make(map[string]prevInfo)
	visited := make(map[string]struct{})
	type queueItem struct {
		id   string
		cost int
	}
	queue := []queueItem{{id: fromStopID, cost: 0}}

	for len(queue) > 0 && len(visited) < 400 {
		minIdx := 0
		for i := 1; i < len(queue); i++ {
			if queue[i].cost < queue[minIdx].cost {
				minIdx = i
			}
		}
		cur := queue[minIdx]
		queue = append(queue[:minIdx], queue[minIdx+1:]...)

		if _, seen := visited[cur.id]; seen {
			continue
		}
		visited[cur.id] = struct{}{}

		if cur.id == toStopID {
			var modes []int
			trace := toStopID
			for trace != fromStopID {
				pe, ok := prevEdge[trace]
				if !ok {
					break
				}
				modes = append(modes, pe.mode)
				trace = pe.from
			}
			for l, r := 0, len(modes)-1; l < r; l, r = l+1, r-1 {
				modes[l], modes[r] = modes[r], modes[l]
			}
			return &PathwayRouteResult{
				DurationSec:    cur.cost,
				DistanceMeters: int(math.Round(distM[toStopID])),
				Modes:          modes,
				FromNodeID:     fromStopID,
				ToNodeID:       toStopID,
				Source:         "gtfs_pathways",
			}
		}

		for _, edge := range idx.Pathways[cur.id] {
			if _, seen := visited[edge.ToStopID]; seen {
				continue
			}
			nextCost := cur.cost + edge.TraversalTimeSec
			prevCost, ok := dist[edge.ToStopID]
			if !ok || nextCost < prevCost {
				dist[edge.ToStopID] = nextCost
				var edgeLen float64
				if edge.LengthM != nil {
					edgeLen = *edge.LengthM
				}
				distM[edge.ToStopID] = distM[cur.id] + edgeLen
				prevEdge[edge.ToStopID] = prevInfo{from: cur.id, mode: edge.Mode}
				queue = append(queue, queueItem{id: edge.ToStopID, cost: nextCost})
			}
		}
	}
	return nil
}

// ComputeStationAccessPathway estimates indoor platform entry/exit time using GTFS Pathways
// between a platform stop and the station entrance (location_type=2) nearest to external coordinates.
func ComputeStationAccessPathway(
	idx *CompactGtfsIndex,
	platformStopID string,
	externalLat, externalLon float64,
	direction string,
) *PathwayRouteResult {
	if idx == nil || len(idx.Pathways) == 0 || len(idx.StationEntrances) == 0 {
		return nil
	}
	plat, ok := idx.Stops[platformStopID]
	if !ok {
		return nil
	}
	stationKey := plat.ParentStation
	if stationKey == "" {
		stationKey = platformStopID
	}
	entrances := idx.StationEntrances[stationKey]
	if len(entrances) == 0 {
		return nil
	}

	cosLat := math.Cos(externalLat * math.Pi / 180.0)
	type rankedEntrance struct {
		eid string
		d2  float64
	}
	ranked := make([]rankedEntrance, 0, len(entrances))
	for _, eid := range entrances {
		em, exists := idx.Stops[eid]
		if !exists {
			ranked = append(ranked, rankedEntrance{eid: eid, d2: math.Inf(1)})
			continue
		}
		dy := (em.Lat - externalLat) * 111_320.0
		dx := (em.Lon - externalLon) * 111_320.0 * cosLat
		ranked = append(ranked, rankedEntrance{eid: eid, d2: dx*dx + dy*dy})
	}
	sort.Slice(ranked, func(i, j int) bool {
		return ranked[i].d2 < ranked[j].d2
	})

	limit := 3
	if len(ranked) < limit {
		limit = len(ranked)
	}
	for i := 0; i < limit; i++ {
		eid := ranked[i].eid
		var res *PathwayRouteResult
		if direction == "entry" {
			res = ComputeGtfsPathwayTime(idx, eid, platformStopID)
		} else {
			res = ComputeGtfsPathwayTime(idx, platformStopID, eid)
		}
		if res != nil {
			return res
		}
	}
	return nil
}
