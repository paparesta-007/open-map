package store

import (
	"fmt"
	"math"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
)

const (
	cellSizeDeg                 = 4.0
	numLonCells                 = 90 // 360 / 4
	numLatCells                 = 45 // 180 / 4
	maxTrailPoints              = 24
	maxAircraftTrailPoints      = 140
	minTrailStepMeters          = 30.0
	minAircraftTrailStepMeters  = 250.0
)

func getCellIndex(lat, lon float64) int {
	safeLat := geo.Clamp(lat, -90.0, 89.999999)
	safeLon := geo.Clamp(geo.NormalizeLon(lon), -180.0, 179.999999)
	latIdx := int(math.Floor((safeLat + 90.0) / cellSizeDeg))
	lonIdx := int(math.Floor((safeLon + 180.0) / cellSizeDeg))
	return latIdx*numLonCells + lonIdx
}

type SpatialStore struct {
	mu        sync.RWMutex
	vehicles  map[string]models.VehicleRecord
	cellIndex map[string]int
	cells     map[int]map[string]struct{}
	trails    map[string][]models.CoordPair
	ttlMs     int64
	stopCh    chan struct{}
	stopOnce  sync.Once
}

func NewSpatialStore(ttlMs int64) *SpatialStore {
	if ttlMs <= 0 {
		ttlMs = 120_000
	}
	return &SpatialStore{
		vehicles:  make(map[string]models.VehicleRecord, 1024),
		cellIndex: make(map[string]int, 1024),
		cells:     make(map[int]map[string]struct{}, 128),
		trails:    make(map[string][]models.CoordPair, 1024),
		ttlMs:     ttlMs,
		stopCh:    make(chan struct{}),
	}
}

func (s *SpatialStore) StartCleanup(interval time.Duration) {
	if interval <= 0 {
		interval = 20 * time.Second
	}
	go func() {
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-ticker.C:
				s.PurgeExpired(time.Now().UnixMilli())
			case <-s.stopCh:
				return
			}
		}
	}()
}

func (s *SpatialStore) StopCleanup() {
	s.stopOnce.Do(func() {
		close(s.stopCh)
	})
}

func (s *SpatialStore) Get(id string) (models.VehicleRecord, bool) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, ok := s.vehicles[id]
	if !ok {
		return models.VehicleRecord{}, false
	}
	if time.Now().UnixMilli()-v.UpdatedAt > s.ttlMs {
		return models.VehicleRecord{}, false
	}
	return v, true
}

func (s *SpatialStore) GetTrail(id string) []models.CoordPair {
	s.mu.RLock()
	defer s.mu.RUnlock()
	v, ok := s.vehicles[id]
	if !ok || time.Now().UnixMilli()-v.UpdatedAt > s.ttlMs {
		return []models.CoordPair{}
	}
	raw := s.trails[id]
	if len(raw) == 0 {
		return []models.CoordPair{{v.Lat, v.Lon}}
	}
	out := make([]models.CoordPair, len(raw))
	copy(out, raw)
	return out
}

func (s *SpatialStore) Upsert(v models.VehicleRecord) {
	if !geo.IsFinite(v.Lat) || !geo.IsFinite(v.Lon) || v.Lat < -90 || v.Lat > 90 {
		return
	}
	v.Lon = geo.NormalizeLon(v.Lon)
	if !geo.IsFinite(v.Altitude) || v.Altitude < 0 {
		v.Altitude = 0
	}
	if !geo.IsFinite(v.Speed) || v.Speed < 0 {
		v.Speed = 0
	}
	v.Heading = geo.NormalizeHeading(v.Heading)

	s.mu.Lock()
	defer s.mu.Unlock()
	s.upsertLocked(v)
}

func (s *SpatialStore) UpsertBatch(batch []models.VehicleRecord) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	count := 0
	for _, v := range batch {
		if !geo.IsFinite(v.Lat) || !geo.IsFinite(v.Lon) || v.Lat < -90 || v.Lat > 90 {
			continue
		}
		v.Lon = geo.NormalizeLon(v.Lon)
		if !geo.IsFinite(v.Altitude) || v.Altitude < 0 {
			v.Altitude = 0
		}
		if !geo.IsFinite(v.Speed) || v.Speed < 0 {
			v.Speed = 0
		}
		v.Heading = geo.NormalizeHeading(v.Heading)
		s.upsertLocked(v)
		count++
	}
	return count
}

func (s *SpatialStore) upsertLocked(v models.VehicleRecord) {
	nextCell := getCellIndex(v.Lat, v.Lon)
	if prevCell, hadPrev := s.cellIndex[v.ID]; hadPrev && prevCell != nextCell {
		if prevSet := s.cells[prevCell]; prevSet != nil {
			delete(prevSet, v.ID)
			if len(prevSet) == 0 {
				delete(s.cells, prevCell)
			}
		}
	}

	targetSet := s.cells[nextCell]
	if targetSet == nil {
		targetSet = make(map[string]struct{}, 16)
		s.cells[nextCell] = targetSet
	}
	targetSet[v.ID] = struct{}{}
	s.cellIndex[v.ID] = nextCell
	s.vehicles[v.ID] = v

	trail := s.trails[v.ID]
	if len(trail) == 0 {
		s.trails[v.ID] = []models.CoordPair{{v.Lat, v.Lon}}
		return
	}

	last := trail[len(trail)-1]
	moved := geo.HaversineMeters(last[0], last[1], v.Lat, v.Lon)
	minStep := minTrailStepMeters
	maxPts := maxTrailPoints
	if v.Type == models.VehicleAircraft {
		minStep = minAircraftTrailStepMeters
		maxPts = maxAircraftTrailPoints
	}
	if moved >= minStep {
		if len(trail) >= maxPts {
			copy(trail, trail[1:])
			trail[len(trail)-1] = models.CoordPair{v.Lat, v.Lon}
		} else {
			trail = append(trail, models.CoordPair{v.Lat, v.Lon})
		}
		s.trails[v.ID] = trail
	}
}

func (s *SpatialStore) Delete(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.deleteLocked(id)
}

func (s *SpatialStore) deleteLocked(id string) {
	if cell, ok := s.cellIndex[id]; ok {
		if set := s.cells[cell]; set != nil {
			delete(set, id)
			if len(set) == 0 {
				delete(s.cells, cell)
			}
		}
		delete(s.cellIndex, id)
	}
	delete(s.vehicles, id)
	delete(s.trails, id)
}

func (s *SpatialStore) PurgeExpired(nowMs int64) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	removed := 0
	for id, v := range s.vehicles {
		if nowMs-v.UpdatedAt > s.ttlMs {
			s.deleteLocked(id)
			removed++
		}
	}
	return removed
}

func (s *SpatialStore) QueryBBox(
	bbox models.BoundingBox,
	types []models.VehicleType,
	maxResults int,
	search string,
	longDistanceBusOnly bool,
) []models.VehicleRecord {
	if maxResults <= 0 {
		maxResults = 4000
	}
	now := time.Now().UnixMilli()
	minLat := geo.Clamp(math.Min(bbox.MinLat, bbox.MaxLat), -90.0, 90.0)
	maxLat := geo.Clamp(math.Max(bbox.MinLat, bbox.MaxLat), -90.0, 90.0)
	minLon := geo.NormalizeLon(bbox.MinLon)
	maxLon := geo.NormalizeLon(bbox.MaxLon)
	query := strings.ToLower(strings.TrimSpace(search))

	var typeFilter map[models.VehicleType]struct{}
	if len(types) > 0 {
		typeFilter = make(map[models.VehicleType]struct{}, len(types))
		for _, t := range types {
			typeFilter[t] = struct{}{}
		}
	}

	matches := make([]models.VehicleRecord, 0, 256)
	checkAndPush := func(v models.VehicleRecord) {
		if now-v.UpdatedAt > s.ttlMs {
			return
		}
		if typeFilter != nil {
			if _, ok := typeFilter[v.Type]; !ok {
				return
			}
		}
		if longDistanceBusOnly && v.Type == models.VehicleBus && (v.Meta == nil || v.Meta.IsLongDistance == nil || !*v.Meta.IsLongDistance) {
			return
		}
		if v.Lat < minLat || v.Lat > maxLat {
			return
		}
		if !geo.IsInLonRange(v.Lon, minLon, maxLon) {
			return
		}
		if query != "" {
			var op, city, routeID, mmsi, reg, acType string
			if v.Meta != nil {
				op = v.Meta.Operator
				city = v.Meta.City
				routeID = v.Meta.RouteID
				mmsi = v.Meta.MMSI
				reg = v.Meta.Registration
				acType = v.Meta.AircraftType
			}
			hay := strings.ToLower(fmt.Sprintf("%s %s %s %s %s %s %s %s", v.Callsign, v.ID, routeID, op, city, mmsi, reg, acType))
			if !strings.Contains(hay, query) {
				return
			}
		}
		matches = append(matches, v)
	}

	latSpan := maxLat - minLat
	lonSpan := maxLon - minLon
	if minLon > maxLon {
		lonSpan = 360.0 - minLon + maxLon
	}

	s.mu.RLock()
	if latSpan > 80 || lonSpan > 160 || query != "" {
		for _, v := range s.vehicles {
			checkAndPush(v)
		}
	} else {
		minLatIdx := int(geo.Clamp(math.Floor((minLat+90.0)/cellSizeDeg), 0, numLatCells-1))
		maxLatIdx := int(geo.Clamp(math.Floor((math.Min(maxLat, 89.999999)+90.0)/cellSizeDeg), 0, numLatCells-1))

		lonRanges := [][2]float64{{minLon, maxLon}}
		if minLon > maxLon {
			lonRanges = [][2]float64{{minLon, 179.999999}, {-180.0, maxLon}}
		}
		for _, lr := range lonRanges {
			minLonIdx := int(geo.Clamp(math.Floor((lr[0]+180.0)/cellSizeDeg), 0, numLonCells-1))
			maxLonIdx := int(geo.Clamp(math.Floor((math.Min(lr[1], 179.999999)+180.0)/cellSizeDeg), 0, numLonCells-1))
			for latIdx := minLatIdx; latIdx <= maxLatIdx; latIdx++ {
				for lonIdx := minLonIdx; lonIdx <= maxLonIdx; lonIdx++ {
					set := s.cells[latIdx*numLonCells+lonIdx]
					for id := range set {
						if v, ok := s.vehicles[id]; ok {
							checkAndPush(v)
						}
					}
				}
			}
		}
	}
	s.mu.RUnlock()

	if len(matches) <= maxResults {
		return matches
	}

	buckets := make(map[models.VehicleType][]models.VehicleRecord, 6)
	for _, v := range matches {
		buckets[v.Type] = append(buckets[v.Type], v)
	}

	baseShares := map[models.VehicleType]float64{
		models.VehicleAircraft: 0.36,
		models.VehicleShip:     0.22,
		models.VehicleTrain:    0.14,
		models.VehicleTram:     0.08,
		models.VehicleMetro:    0.04,
		models.VehicleBus:      0.16,
	}

	quotas := make(map[models.VehicleType]int, 6)
	allocated := 0
	for _, t := range models.AllVehicleTypes {
		capVal := int(math.Floor(float64(maxResults) * baseShares[t]))
		q := len(buckets[t])
		if capVal < q {
			q = capVal
		}
		quotas[t] = q
		allocated += q
	}

	priorityOrder := []models.VehicleType{
		models.VehicleAircraft,
		models.VehicleTrain,
		models.VehicleTram,
		models.VehicleMetro,
		models.VehicleShip,
		models.VehicleBus,
	}
	leftover := maxResults - allocated
	for _, t := range priorityOrder {
		if leftover <= 0 {
			break
		}
		extra := len(buckets[t]) - quotas[t]
		if extra > 0 {
			grant := extra
			if leftover < grant {
				grant = leftover
			}
			quotas[t] += grant
			leftover -= grant
		}
	}

	result := make([]models.VehicleRecord, 0, maxResults)
	for _, t := range priorityOrder {
		list := buckets[t]
		quota := quotas[t]
		if quota <= 0 {
			continue
		}
		if len(list) <= quota {
			result = append(result, list...)
		} else {
			step := float64(len(list)) / float64(quota)
			for i := 0; i < quota; i++ {
				idx := int(math.Floor(float64(i) * step))
				if idx < len(list) {
					result = append(result, list[idx])
				}
			}
		}
	}
	return result
}

func (s *SpatialStore) GetStats() models.StoreStats {
	now := time.Now().UnixMilli()
	var stats models.StoreStats
	s.mu.RLock()
	defer s.mu.RUnlock()
	for _, v := range s.vehicles {
		if now-v.UpdatedAt > s.ttlMs {
			continue
		}
		switch v.Type {
		case models.VehicleAircraft:
			stats.Aircraft++
		case models.VehicleShip:
			stats.Ship++
		case models.VehicleTrain:
			stats.Train++
		case models.VehicleMetro:
			stats.Metro++
		case models.VehicleTram:
			stats.Tram++
		case models.VehicleBus:
			stats.Bus++
		}
		stats.Total++
	}
	return stats
}
