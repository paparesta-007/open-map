package store

import (
	"testing"
	"time"

	"livetracking-backend/internal/models"
)

func TestSpatialStoreUpsertQueryStatsAndExpiry(t *testing.T) {
	s := NewSpatialStore(60_000)
	now := time.Now().UnixMilli()

	s.UpsertBatch([]models.VehicleRecord{
		{
			ID:        "torino-gtt:1",
			Type:      models.VehicleTram,
			Callsign:  "Tram 4",
			Lat:       45.062,
			Lon:       7.678,
			Speed:     8.5,
			Heading:   45,
			UpdatedAt: now,
			Meta:      &models.VehicleMeta{Operator: "GTT Torino", City: "Torino", RouteID: "4"},
		},
		{
			ID:        "torino-gtt:2",
			Type:      models.VehicleBus,
			Callsign:  "Linea 59",
			Lat:       45.080,
			Lon:       7.690,
			Speed:     10,
			Heading:   180,
			UpdatedAt: now,
		},
		{
			ID:        "expired:1",
			Type:      models.VehicleBus,
			Callsign:  "Old Bus",
			Lat:       45.065,
			Lon:       7.680,
			UpdatedAt: now - 120_000,
		},
	})

	// Move vehicle > 30m to append breadcrumb trail
	s.Upsert(models.VehicleRecord{
		ID:        "torino-gtt:1",
		Type:      models.VehicleTram,
		Callsign:  "Tram 4",
		Lat:       45.064,
		Lon:       7.680,
		Speed:     9.0,
		Heading:   40,
		UpdatedAt: now + 1000,
		Meta:      &models.VehicleMeta{Operator: "GTT Torino", City: "Torino", RouteID: "4"},
	})

	trail := s.GetTrail("torino-gtt:1")
	if len(trail) != 2 {
		t.Fatalf("expected 2 trail points, got %d", len(trail))
	}

	hits := s.QueryBBox(models.BoundingBox{MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8}, nil, 100, "", false)
	if len(hits) != 2 {
		t.Fatalf("expected 2 live hits, got %d", len(hits))
	}

	searchHits := s.QueryBBox(models.BoundingBox{MinLat: -90, MaxLat: 90, MinLon: -180, MaxLon: 180}, nil, 100, "tram 4", false)
	if len(searchHits) != 1 || searchHits[0].ID != "torino-gtt:1" {
		t.Fatalf("expected search hit torino-gtt:1, got %+v", searchHits)
	}

	stats := s.GetStats()
	if stats.Total != 2 || stats.Tram != 1 || stats.Bus != 1 {
		t.Fatalf("unexpected stats: %+v", stats)
	}

	if removed := s.PurgeExpired(now); removed != 1 {
		t.Fatalf("expected 1 expired removed, got %d", removed)
	}
}
