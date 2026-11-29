package poi

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"livetracking-backend/internal/models"
	"livetracking-backend/internal/store"
)

func boolPtr(b bool) *bool       { return &b }
func intPtr(i int) *int          { return &i }
func floatPtr(f float64) *float64 { return &f }

// ============================================================================
// 1. Flight & Ship Enrichment Tests
// ============================================================================

func TestFlightEnrichmentAndInterpolation(t *testing.T) {
	arc := InterpolateGreatCircle(45.6301, 8.7255, 50.0379, 8.5622, 10)
	if len(arc) != 11 {
		t.Fatalf("expected 11 great-circle points, got %d", len(arc))
	}
	same := InterpolateGreatCircle(45.0, 7.6, 45.0, 7.6, 10)
	if len(same) != 2 {
		t.Fatalf("expected 2 points for identical coordinates, got %d", len(same))
	}

	var airframeHits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasPrefix(r.URL.Path, "/v0/aircraft/"):
			airframeHits.Add(1)
			_, _ = w.Write([]byte(`{"response":{"aircraft":{"manufacturer":"Airbus","type":"A350-900","registration":"D-AIXA","registered_owner":"Lufthansa","registered_owner_country_name":"Germany"}}}`))
		case strings.HasPrefix(r.URL.Path, "/pub/photos/hex/"):
			_, _ = w.Write([]byte(`{"photos":[{"thumbnail":{"src":"https://img.example/thumb.jpg"},"thumbnail_large":{"src":"https://img.example/large.jpg"},"photographer":"Spotter","link":"https://ps.example/1"}]}`))
		case strings.HasPrefix(r.URL.Path, "/v0/callsign/"):
			_, _ = w.Write([]byte(`{"response":{"flightroute":{"callsign_iata":"LH254","callsign_icao":"DLH254","airline":{"name":"Lufthansa"},"origin":{"iata_code":"FRA","icao_code":"EDDF","name":"Frankfurt","municipality":"Frankfurt","country_name":"Germany","latitude":50.0379,"longitude":8.5622},"destination":{"iata_code":"MXP","icao_code":"LIMC","name":"Milan Malpensa","municipality":"Milano","country_name":"Italy","latitude":45.6301,"longitude":8.7255}}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	svc := NewFlightEnrichmentService(WithFlightBaseURLs(srv.URL, srv.URL, srv.URL))
	v := models.VehicleRecord{
		ID:       "air:3c6444",
		Type:     models.VehicleAircraft,
		Callsign: "DLH254",
		Lat:      47.5,
		Lon:      8.6,
		Altitude: 9500,
		Speed:    230,
		Heading:  180,
	}
	trail := []models.CoordPair{{48.2, 8.6}, {47.8, 8.6}}
	details := svc.BuildEnrichedFlightRoute(context.Background(), v, trail)
	if details.Source != "flight" {
		t.Fatalf("expected source=flight, got %q", details.Source)
	}
	if details.FlightInfo == nil || details.FlightInfo.OriginAirport == nil || details.FlightInfo.DestinationAirport == nil {
		t.Fatalf("expected populated origin and destination airports")
	}
	if details.FlightInfo.OriginAirport.IATA != "FRA" || details.FlightInfo.DestinationAirport.IATA != "MXP" {
		t.Fatalf("unexpected airports: %+v -> %+v", details.FlightInfo.OriginAirport, details.FlightInfo.DestinationAirport)
	}
	if details.FlightInfo.PhotoURL != "https://img.example/large.jpg" || len(details.FlightInfo.Photos) != 1 {
		t.Fatalf("expected planespotters photo, got %+v", details.FlightInfo)
	}
	if details.FlightInfo.ProgressPct == nil || *details.FlightInfo.ProgressPct < 1 || *details.FlightInfo.ProgressPct > 99 {
		t.Fatalf("unexpected progressPct: %v", details.FlightInfo.ProgressPct)
	}
	if len(details.Shape) < 20 || len(details.ProjectedPath) == 0 {
		t.Fatalf("expected shape and projectedPath, got %d / %d", len(details.Shape), len(details.ProjectedPath))
	}

	// Second lookup must hit TTL cache
	_ = svc.BuildEnrichedFlightRoute(context.Background(), v, nil)
	if airframeHits.Load() != 1 {
		t.Fatalf("expected cached airframe lookup (1 HTTP hit), got %d", airframeHits.Load())
	}

	// Disabled enrichment falls back to forward vector trail
	disabled := NewFlightEnrichmentService(WithFlightEnabled(false))
	fallback := disabled.BuildEnrichedFlightRoute(context.Background(), v, nil)
	if fallback.Source != "trail" || len(fallback.ProjectedPath) != 3 {
		t.Fatalf("expected trail source and 3 projected points, got %s len=%d", fallback.Source, len(fallback.ProjectedPath))
	}
}

func TestShipEnrichmentAndClassification(t *testing.T) {
	if ClassifyAISShipType(intPtr(60)) != "Nave Passeggeri / Traghetto" {
		t.Fatalf("unexpected classification for 60")
	}
	if ClassifyAISShipType(intPtr(71)) != "Nave Cargo / Portacontainer" {
		t.Fatalf("unexpected classification for 71")
	}
	if ClassifyAISShipType(intPtr(80)) != "Petroliera / Chimichiera" {
		t.Fatalf("unexpected classification for 80")
	}
	if ClassifyAISShipType(intPtr(31)) != "Rimorchiatore" {
		t.Fatalf("unexpected classification for 31")
	}
	if ClassifyAISShipType(intPtr(37)) != "Yacht / Diporto" {
		t.Fatalf("unexpected classification for 37")
	}
	if ClassifyAISShipType(nil) != "" {
		t.Fatalf("expected empty classification for nil")
	}

	disabled := NewShipEnrichmentService(WithShipEnabled(false))
	v := models.VehicleRecord{
		ID:       "ship:247123456",
		Type:     models.VehicleShip,
		Callsign: "GNV LA SUPERBA",
		Lat:      44.4,
		Lon:      8.9,
		Heading:  180,
		Speed:    9.5,
		Meta:     &models.VehicleMeta{MMSI: "247123456", Destination: "PALERMO"},
	}
	det := disabled.BuildEnrichedShipRoute(context.Background(), v, []models.CoordPair{{44.42, 8.91}, {44.4, 8.9}})
	if det.Destination != "PALERMO" || det.ShipInfo == nil || det.ShipInfo.MMSI != "247123456" || len(det.ProjectedPath) != 3 {
		t.Fatalf("unexpected disabled ship details: %+v", det)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasPrefix(r.URL.Path, "/v1/vessels/"):
			_, _ = w.Write([]byte(`{"properties":{"name":"GNV LA SUPERBA","imo":9214276,"callsign":"IBBW","destination":"GENOVA","flag":"IT","length":211.4,"beam":30.4,"draught":6.85,"type":60}}`))
		case r.URL.Path == "/w/api.php":
			_, _ = w.Write([]byte(`{"query":{"pages":{"1":{"title":"File:GNV La Superba IMO 9214276.jpg","imageinfo":[{"thumburl":"https://commons.example/ship.jpg","descriptionurl":"https://commons.example/File:1","mime":"image/jpeg","extmetadata":{"Artist":{"value":"<a href='x'>Mario Rossi</a>"}}}]}}}}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	enabled := NewShipEnrichmentService(WithShipBaseURLs(srv.URL, srv.URL))
	enriched := enabled.BuildEnrichedShipRoute(context.Background(), v, nil)
	if enriched.ShipInfo == nil || enriched.ShipInfo.IMO == nil || *enriched.ShipInfo.IMO != 9214276 {
		t.Fatalf("expected IMO 9214276, got %+v", enriched.ShipInfo)
	}
	if enriched.ShipInfo.PhotoAuthor != "Mario Rossi" || enriched.ShipInfo.ShipTypeName != "Nave Passeggeri / Traghetto" {
		t.Fatalf("unexpected ship metadata: %+v", enriched.ShipInfo)
	}
}

// ============================================================================
// 2. Airports Tests
// ============================================================================

func TestAirportServiceBoundsSearchAndBoard(t *testing.T) {
	st := store.NewSpatialStore(60_000)
	defer st.StopCleanup()
	nowMs := time.Now().UnixMilli()

	st.Upsert(models.VehicleRecord{
		ID:        "air:3c6444",
		Type:      models.VehicleAircraft,
		Callsign:  "TST123A",
		Lat:       45.45,
		Lon:       8.95,
		Altitude:  2200,
		Speed:     135,
		Heading:   318,
		UpdatedAt: nowMs,
		Meta:      &models.VehicleMeta{AircraftType: "A359", AircraftSize: models.AircraftHeavy, Origin: "FRA", Destination: "MXP"},
	})
	st.Upsert(models.VehicleRecord{
		ID:        "air:4ca111",
		Type:      models.VehicleAircraft,
		Callsign:  "TST456B",
		Lat:       45.52,
		Lon:       8.75,
		Altitude:  1600,
		Speed:     145,
		Heading:   170,
		UpdatedAt: nowMs,
		Meta:      &models.VehicleMeta{AircraftType: "B738", AircraftSize: models.AircraftMedium},
	})
	st.Upsert(models.VehicleRecord{
		ID:        "air:heli1",
		Type:      models.VehicleAircraft,
		Callsign:  "HELI01",
		Lat:       45.62,
		Lon:       8.73,
		Altitude:  400,
		Speed:     40,
		Heading:   90,
		UpdatedAt: nowMs,
		Meta:      &models.VehicleMeta{IsHelicopter: boolPtr(true)},
	})

	svc := NewAirportService(NewFlightEnrichmentService(WithFlightEnabled(false)), st)

	bbox := models.BoundingBox{MinLat: 45.0, MaxLat: 46.0, MinLon: 8.5, MaxLon: 9.8}
	inBounds := svc.GetAirportsInBounds(bbox)
	hasMXP, hasLIN := false, false
	for _, ap := range inBounds {
		if ap.IATA == "MXP" {
			hasMXP = true
		}
		if ap.IATA == "LIN" {
			hasLIN = true
		}
	}
	if !hasMXP || !hasLIN {
		t.Fatalf("expected MXP and LIN in Lombardia bbox, got %+v", inBounds)
	}

	hits := svc.SearchAirports("Malpensa", 5)
	if len(hits) == 0 || hits[0].IATA != "MXP" {
		t.Fatalf("expected MXP first for Malpensa search, got %+v", hits)
	}

	board, ok := svc.GetAirportBoard(context.Background(), "MXP", st)
	if !ok || board == nil || board.Airport.IATA != "MXP" {
		t.Fatalf("expected valid MXP board")
	}
	if len(board.Arrivals) == 0 || board.Arrivals[0].Callsign != "TST123A" {
		t.Fatalf("expected TST123A in MXP arrivals, got %+v", board.Arrivals)
	}
	if len(board.Departures) == 0 || board.Departures[0].Callsign != "TST456B" {
		t.Fatalf("expected TST456B in MXP departures, got %+v", board.Departures)
	}
	for _, f := range append(board.Arrivals, board.Departures...) {
		if f.Callsign == "HELI01" {
			t.Fatalf("expected helicopter excluded from airport board")
		}
	}
	if _, found := svc.GetAirportBoard(context.Background(), "ZZZ", st); found {
		t.Fatalf("expected ZZZ airport not found")
	}
}

// ============================================================================
// 3. Parking Service Tests
// ============================================================================

func TestParkingParsersAndService(t *testing.T) {
	torinoXML := `
      <traffic_data generation_time="2026-11-14T14:42:52Z">
        <PK_data Name="BODONI" ID="2" status="1" Total="460" Free="7" tendence="1" lat="45.063553" lng="7.683574"/>
        <PK_data Name="ROMA SAN CARLO" ID="10" status="1" Total="500" Free="320" lat="45.0672" lng="7.6819"/>
        <PK_data Name="OFFLINE_PK" ID="99" status="0" Total="200" lat="45.0700" lng="7.6900"/>
      </traffic_data>`
	torino := ParseTorino5tXML(torinoXML)
	if len(torino) != 2 {
		t.Fatalf("expected 2 torino parkings, got %d", len(torino))
	}
	if torino[0].ID != "torino:2" || *torino[0].OccupiedSpots != 453 || *torino[0].OccupancyPct != 98 || torino[0].Availability != "low" {
		t.Fatalf("unexpected torino[0]: %+v", torino[0])
	}

	firenzeRaw := []byte(`{
      "type": "FeatureCollection",
      "features": [
        {"geometry":{"type":"Point","coordinates":[11.249,43.776]},"properties":{"id":"101","nome":"S.M.N.","posti_totali":"900","posti_liberi":"0","orario":"00:00 - 24:00"}},
        {"geometry":{"type":"Point","coordinates":[11.22,43.79]},"properties":{"id":"102","nome":"Novoli","posti_totali":"242","posti_liberi":"279"}}
      ]
    }`)
	firenze := ParseFirenzeGeoJSON(firenzeRaw)
	if len(firenze) != 2 || firenze[0].Availability != "full" || *firenze[1].OccupiedSpots != 0 || *firenze[1].OccupancyPct != 0 {
		t.Fatalf("unexpected firenze results: %+v", firenze)
	}

	bologna := ParseBolognaODSJSON([]byte(`{"results":[{"guid":"b1","parcheggio":"Autostazione","posti_liberi":120,"posti_occupati":380,"posti_totali":500,"data":"2026-11-14T15:30:00+00:00","coordinate":{"lat":44.5048,"lon":11.3474}}]}`))
	if len(bologna) != 1 || *bologna[0].OccupancyPct != 76 || bologna[0].Availability != "ok" {
		t.Fatalf("unexpected bologna: %+v", bologna)
	}

	verona := ParseVeronaAMT3JSON([]byte(`{"Numeri Parcheggi":[{"id":"217","ts":"1794667841","parcheggio":"Centro","posti_totali":"429","posti_liberi":"3","parkingNumberOfOccupiedSpaces":"426"}]}`))
	if len(verona) != 1 || verona[0].ID != "verona:217" || verona[0].Availability != "low" {
		t.Fatalf("unexpected verona: %+v", verona)
	}

	odhStations := []byte(`{"data":[{"scode":"BZ01","sname":"Walther","sorigin":"COMUNE_BZ","scoordinate":{"x":11.354,"y":46.498},"smetadata":{"capacity":500,"municipality":"Bolzano","mainaddress":"Piazza Walther"}},{"scode":"A1","sname":"Airport","sorigin":"ABD","scoordinate":{"x":11.326,"y":46.46},"smetadata":{"capacity":-1,"municipality":"Bolzano"}},{"scode":"SBB1","sname":"Zurich","sorigin":"SBB","scoordinate":{"x":8.54,"y":47.37},"smetadata":{"capacity":100}}]}`)
	odhLatest := []byte(`{"data":[{"scode":"BZ01","sorigin":"COMUNE_BZ","tname":"free","mvalue":140,"mvalidtime":"2026-11-14T14:40:00Z"},{"scode":"A1","sorigin":"ABD","tname":"free","mvalue":55,"mvalidtime":"2026-11-14T14:41:00Z"},{"scode":"A1","sorigin":"ABD","tname":"occupied","mvalue":45,"mvalidtime":"2026-11-14T14:41:00Z"},{"scode":"SBB1","sorigin":"SBB","tname":"free","mvalue":20}]}`)
	odh := ParseOpenDataHubStations(odhStations, odhLatest)
	if len(odh) != 2 || *odh[1].TotalSpots != 100 || *odh[1].OccupancyPct != 45 {
		t.Fatalf("unexpected odh: %+v", odh)
	}

	// Test live refresh with one failing source & partial fallback
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/torino":
			_, _ = w.Write([]byte(torinoXML))
		case r.URL.Path == "/firenze":
			_, _ = w.Write(firenzeRaw)
		case r.URL.Path == "/bologna":
			http.Error(w, "upstream down", http.StatusBadGateway)
		case r.URL.Path == "/verona":
			_, _ = w.Write([]byte(`{"Numeri Parcheggi":[{"id":"217","ts":"1794667841","parcheggio":"Centro","posti_totali":"429","posti_liberi":"3","parkingNumberOfOccupiedSpaces":"426"}]}`))
		case strings.Contains(r.URL.Path, "/ParkingStation/*/latest"):
			_, _ = w.Write(odhLatest)
		case strings.Contains(r.URL.Path, "/ParkingStation"):
			_, _ = w.Write(odhStations)
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	svc := NewParkingService(WithParkingURLs(srv.URL+"/torino", srv.URL+"/firenze", srv.URL+"/bologna", srv.URL+"/verona", srv.URL))
	svc.Refresh(context.Background())

	total, sources := svc.GetSummary()
	if total != 7 || sources["torino-5t"] != 2 || sources["bologna-ods"] != 0 {
		t.Fatalf("unexpected parking summary total=%d sources=%+v", total, sources)
	}
	resp := svc.GetParkingsInBounds(models.BoundingBox{MinLat: 45.0, MaxLat: 45.2, MinLon: 7.5, MaxLon: 7.8}, 10)
	if resp.Total != 2 {
		t.Fatalf("expected 2 torino parkings in bbox, got %d", resp.Total)
	}
	if _, ok := svc.GetParkingByID("torino:2"); !ok {
		t.Fatalf("expected torino:2 lookup success")
	}
	hits := svc.SearchParkings("bodoni", nil, nil, 5)
	if len(hits) != 1 || hits[0].ID != "torino:2" {
		t.Fatalf("expected bodoni hit, got %+v", hits)
	}
	svc.Start()
	svc.Stop()
}

// ============================================================================
// 4. Fuel Price Service Tests
// ============================================================================

func TestFuelParsersAndService(t *testing.T) {
	stationsCSV := "\ufeff" + strings.Join([]string{
		"Estrazione del 2026-11-13",
		"idImpianto|Gestore|Bandiera|Tipo Impianto|Nome Impianto|Indirizzo|Comune|Provincia|Latitudine|Longitudine",
		"3464|ROSSI CARBURANTI S.R.L.|Q8|Stradale|Q8 ROMA 12|VIA ROMA 12|TORINO|TO|45.0703|7.6869",
		"3465|BIANCHI SRL|Agip Eni|Stradale|ENI CORSO FRANCIA|CORSO FRANCIA 99|TORINO|TO|NULL|7.6400",
		"9999|FUORI CONFINE|Esso|Stradale|OUT|VIA ESTERA 1|ZURIGO|CH|60.0|20.0",
	}, "\n")
	pricesCSV := strings.Join([]string{
		"Estrazione del 2026-11-13",
		"idImpianto|descCarburante|prezzo|isSelf|dtComu",
		"3464|Gasolio|1.699|0|13/11/2026 07:30:00",
		"3464|Benzina|1.849|0|13/11/2026 07:30:00",
		"3464|Benzina|1.749|1|13/11/2026 07:30:00",
		"3464|Gasolio|1.629|1|13/11/2026 07:30:00",
		"3464|Metano|99.9|1|13/11/2026 07:30:00",
	}, "\n")

	extDate, stMap := ParseMimitStationsCSV(stationsCSV)
	if extDate != "2026-11-13" || len(stMap) != 1 || stMap["3464"] == nil {
		t.Fatalf("unexpected parsed stations: date=%s len=%d", extDate, len(stMap))
	}
	prDate := ParseMimitPricesCSV(pricesCSV, stMap)
	if prDate != "2026-11-13" || len(stMap["3464"].Prices) != 4 {
		t.Fatalf("unexpected prices: date=%s len=%d", prDate, len(stMap["3464"].Prices))
	}
	if stMap["3464"].Prices[0].Fuel != "Benzina" || !stMap["3464"].Prices[0].IsSelf || stMap["3464"].Prices[0].Price != 1.749 {
		t.Fatalf("unexpected price sort order: %+v", stMap["3464"].Prices)
	}

	// Semicolon CSV + Refresh via HTTP
	semiStations := strings.Join([]string{
		"Estrazione del 14/11/2026",
		"idImpianto;Gestore;Bandiera;Tipo Impianto;Nome Impianto;Indirizzo;Comune;Provincia;Latitudine;Longitudine",
		"101;VERDI SRL;IP;Autostradale;AREA PO EST;A1 KM 12;TORINO;TO;45.0680;7.6900",
		"102;NERI SRL;Eni;Stradale;ENI RACCONIGI;CORSO RACCONIGI 40;TORINO;TO;45.0690;7.6500",
	}, "\n")
	semiPrices := strings.Join([]string{
		"Estrazione del 14/11/2026",
		"idImpianto;descCarburante;prezzo;isSelf;dtComu",
		"101;Benzina;1.799;1;14/11/2026 08:00:00",
		"102;Benzina;1.719;1;14/11/2026 08:00:00",
		"102;GPL;0.729;0;14/11/2026 08:00:00",
	}, "\n")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/stations":
			_, _ = w.Write([]byte(semiStations))
		case "/prices":
			_, _ = w.Write([]byte(semiPrices))
		}
	}))
	defer srv.Close()

	svc := NewFuelPriceService(WithFuelURLs(srv.URL+"/stations", srv.URL+"/prices"))
	svc.Refresh(context.Background())
	if svc.GetExtractedAt() != "14/11/2026" {
		t.Fatalf("expected 14/11/2026, got %q", svc.GetExtractedAt())
	}

	bbox := models.BoundingBox{MinLat: 45.0, MaxLat: 45.15, MinLon: 7.55, MaxLon: 7.75}
	gpl := svc.GetStationsInBounds(bbox, FuelQueryOptions{FuelType: "GPL", SelfOnly: false})
	if len(gpl.Stations) != 1 || gpl.Stations[0].ID != "102" {
		t.Fatalf("expected station 102 for GPL filter, got %+v", gpl.Stations)
	}
	cheapest, ok := svc.FindCheapestNearby(45.069, 7.67, 5000, "Benzina", true)
	if !ok || cheapest.Station.ID != "102" || cheapest.BestPrice != 1.719 {
		t.Fatalf("expected cheapest station 102 @ 1.719, got %+v", cheapest)
	}
	if hits := svc.SearchStations("racconigi", nil, nil, 5); len(hits) != 1 || hits[0].ID != "102" {
		t.Fatalf("expected racconigi search hit, got %+v", hits)
	}
	if _, found := svc.GetStationByID("101"); !found {
		t.Fatalf("expected station 101 by ID")
	}
	if NormalizeFuelCategory("Blue Diesel") != "Blue Diesel" || NormalizeFuelCategory("Benzina") != "Benzina" {
		t.Fatalf("unexpected fuel category normalization")
	}
}

// ============================================================================
// 5. GBFS Micromobility Tests
// ============================================================================

func TestGbfsParsersAndService(t *testing.T) {
	v2 := ParseGbfsDiscovery([]byte(`{"data":{"en":{"feeds":[{"name":"free_bike_status","url":"https://x/free"},{"name":"vehicle_types","url":"https://x/vt"}]}}}`))
	if v2["free_bike_status"] != "https://x/free" {
		t.Fatalf("unexpected v2 discovery: %+v", v2)
	}
	v3 := ParseGbfsDiscovery([]byte(`{"version":"3.0","data":{"feeds":[{"name":"vehicle_status","url":"https://x/v3/vs"},{"name":"station_information","url":"https://x/v3/si"}]}}`))
	if v3["vehicle_status"] != "https://x/v3/vs" {
		t.Fatalf("unexpected v3 discovery: %+v", v3)
	}

	types := ParseGbfsVehicleTypes([]byte(`{"data":{"vehicle_types":[{"vehicle_type_id":"sc1","form_factor":"scooter_standing","propulsion_type":"electric","name":"Monopattino"},{"vehicle_type_id":"eb1","form_factor":"bicycle","propulsion_type":"electric_assist","name":[{"language":"it","text":"E-Bike"}]}]}}`), "bird")
	romeBird := GbfsSystemConfig{ID: "bird-rome", Operator: "Bird", BrandKey: "bird", City: "Roma", Country: "IT", CenterLat: 41.9028, CenterLon: 12.4964, RadiusKm: 25}
	free := ParseGbfsFreeVehicles(romeBird, []byte(`{"last_updated":1760000000,"data":{"bikes":[{"bike_id":"b1","lat":41.901,"lon":12.495,"is_reserved":false,"is_disabled":false,"vehicle_type_id":"sc1","current_fuel_percent":0.78,"current_range_meters":21400,"rental_uris":{"web":"https://ride.bird.co/b1"}},{"bike_id":"b2","lat":41.902,"lon":12.496,"is_disabled":true},{"bike_id":"b3","lat":41.903,"lon":12.497,"is_reserved":true}]}}`), types)
	if len(free) != 1 || *free[0].BatteryPct != 78 || free[0].Category != "scooter" {
		t.Fatalf("unexpected free vehicles: %+v", free)
	}

	stations := ParseGbfsStations(
		GbfsSystemConfig{ID: "milan-bikemi", Operator: "BikeMi", BrandKey: "bikemi", City: "Milano"},
		[]byte(`{"data":{"stations":[{"station_id":"101","name":"Duomo","lat":45.4641,"lon":9.1919,"capacity":36},{"station_id":"102","name":[{"language":"it","text":"Garibaldi"}],"lat":45.485,"lon":9.187}]}}`),
		[]byte(`{"last_updated":1760000100,"data":{"stations":[{"station_id":"101","num_bikes_available":14,"num_docks_available":22,"is_renting":true},{"station_id":"102","num_vehicles_available":6,"num_docks_available":10,"is_installed":true}]}}`),
	)
	if len(stations) != 2 || *stations[1].Capacity != 16 {
		t.Fatalf("unexpected stations: %+v", stations)
	}

	// HTTP live polling test
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/gbfs.json":
			_, _ = w.Write([]byte(`{"version":"3.0","data":{"feeds":[{"name":"vehicle_status","url":"` + srv.URL + `/vs.json"}]}}`))
		case "/vs.json":
			_, _ = w.Write([]byte(`{"last_updated":1760000000,"data":{"vehicles":[{"vehicle_id":"c1","lat":45.070,"lon":7.686,"current_fuel_percent":88}]}}`))
		}
	}))
	defer srv.Close()

	turinSys := GbfsSystemConfig{ID: "cooltra-turin", Operator: "Cooltra", BrandKey: "cooltra", City: "Torino", Country: "IT", DiscoveryURL: srv.URL + "/gbfs.json", CenterLat: 45.0703, CenterLon: 7.6869, RadiusKm: 18}
	svc := NewGbfsService(WithGbfsSystems([]GbfsSystemConfig{turinSys}))
	res := svc.GetItemsInBounds(context.Background(), models.BoundingBox{MinLat: 45.05, MaxLat: 45.09, MinLon: 7.65, MaxLon: 7.72}, 10)
	if res.Total != 1 || len(res.Items) != 1 || res.Items[0].ID != "cooltra-turin::v::c1" {
		t.Fatalf("unexpected GBFS live response: %+v", res)
	}
	if item, ok := svc.GetItemByID("cooltra-turin::v::c1"); !ok || *item.BatteryPct != 88 {
		t.Fatalf("expected item lookup by ID")
	}
	if hits := svc.SearchItems("cooltra", nil, nil, 5); len(hits) != 1 {
		t.Fatalf("expected SearchItems hit, got %+v", hits)
	}
}

// ============================================================================
// 6. Webcam Service Tests
// ============================================================================

func TestWebcamServiceAndPreviewCache(t *testing.T) {
	var previewHits atomic.Int32
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/torinometeo":
			_, _ = w.Write([]byte(`{"items":[{"id":77,"page_title":"Torino","view":"Centro","sub_domain":"centro","stream_url":"UC1234567890","mapcenter_lat":45.071,"mapcenter_lon":7.685}]}`))
		case r.URL.Path == "/odh":
			_, _ = w.Write([]byte(`{"Items":[{"Id":"CAM1","Active":true,"Detail":{"it":{"Title":"Bolzano Centro"}},"GpsInfo":[{"Latitude":46.49,"Longitude":11.35}],"WebCamProperties":{"PreviewUrl":"` + srv.URL + `/img.jpg"}}]}`))
		case strings.HasPrefix(r.URL.Path, "/windy"):
			_, _ = w.Write([]byte(`{"webcams":[{"webcamId":999,"title":"Windy Test","location":{"city":"Torino","latitude":45.075,"longitude":7.688},"images":{"current":{"preview":"` + srv.URL + `/img.jpg"}}}]}`))
		case r.URL.Path == "/img.jpg":
			previewHits.Add(1)
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte{0xFF, 0xD8, 0xFF, 0xE0})
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	svc := NewWebcamService(
		WithWebcamWindyKey("test-key"),
		WithWebcamURLs(srv.URL+"/torinometeo", srv.URL+"/odh", srv.URL+"/windy"),
	)
	cams := svc.GetWebcamsInBounds(context.Background(), models.BoundingBox{MinLat: 44.95, MaxLat: 45.15, MinLon: 7.55, MaxLon: 7.8}, 50)
	if len(cams) < 4 {
		t.Fatalf("expected baseline + torinometeo + windy webcams, got %d", len(cams))
	}

	if hits := svc.SearchWebcams("torino", 5); len(hits) == 0 {
		t.Fatalf("expected webcam search hits for torino")
	}

	preview, ok := svc.FetchWebcamPreview(context.Background(), "windy:999", false)
	if !ok || preview == nil || preview.ContentType != "image/jpeg" || len(preview.Data) != 4 {
		t.Fatalf("unexpected preview: ok=%v %+v", ok, preview)
	}
	// Cached second fetch
	_, ok = svc.FetchWebcamPreview(context.Background(), "windy:999", false)
	if !ok || previewHits.Load() != 1 {
		t.Fatalf("expected cached preview (1 hit), got %d", previewHits.Load())
	}
	// Bypass cache
	_, ok = svc.FetchWebcamPreview(context.Background(), "windy:999", true)
	if !ok || previewHits.Load() != 2 {
		t.Fatalf("expected cache bypass (2 hits), got %d", previewHits.Load())
	}
}

// ============================================================================
// 7. Geocoding Service Tests
// ============================================================================

type mockTransitSearcher struct{}

func (m mockTransitSearcher) SearchStops(_ context.Context, query string, _, _ *float64, _ int) ([]models.MapStopPin, error) {
	return []models.MapStopPin{{StopID: "s1", StopName: query + " Stop", FeedID: "gtt", VehicleType: models.VehicleBus, Lat: 45.07, Lon: 7.68}}, nil
}
func (m mockTransitSearcher) SearchRoutes(_ context.Context, query string, _, _ *float64, _ int) ([]models.LineSearchResult, error) {
	return []models.LineSearchResult{{FeedID: "gtt", Line: "4", RouteID: "4", VehicleType: models.VehicleTram}}, nil
}

func TestGeocodingPlacesReverseAndVehicles(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/api/":
			_, _ = w.Write([]byte(`{"features":[{"geometry":{"coordinates":[7.6754,45.0598]},"properties":{"osm_type":"N","osm_id":9358622087,"osm_key":"shop","osm_value":"supermarket","name":"Esselunga","street":"Via Paolo Sacchi","housenumber":"1","city":"Torino","country":"Italia"}},{"geometry":{"coordinates":[7.675,45.06]},"properties":{"osm_type":"N","osm_id":12345,"osm_key":"highway","osm_value":"bus_stop","name":"Esselunga Fermata"}}]}`))
		case "/search":
			_, _ = w.Write([]byte(`[{"place_id":991,"lat":"45.05985","lon":"7.67542","display_name":"Esselunga, 1, Via Paolo Sacchi, Torino, Italia","name":"Esselunga","category":"shop","type":"supermarket","address":{"road":"Via Paolo Sacchi","house_number":"1","city":"Torino","country":"Italia"}},{"place_id":992,"lat":"45.0462","lon":"7.6645","display_name":"Esselunga, 21, Corso Bramante, Torino, Italia","name":"Esselunga","category":"shop","type":"supermarket","address":{"road":"Corso Bramante","house_number":"21","city":"Torino","country":"Italia"}}]`))
		case "/reverse":
			_, _ = w.Write([]byte(`{"place_id":555,"lat":"45.0703","lon":"7.6869","name":"Piazza Castello","address":{"road":"Piazza Castello","city":"Torino","country":"Italia"}}`))
		}
	}))
	defer srv.Close()

	svc := NewGeocodingService(
		WithGeocodingURLs(srv.URL, srv.URL),
		WithGeocodingTransitSearcher(mockTransitSearcher{}),
	)

	// Coordinate parsing
	coordRes := svc.SearchPlaces(context.Background(), "45.0703, 7.6869", nil, nil, 5, false)
	if len(coordRes) != 1 || coordRes[0].Kind != "coordinate" {
		t.Fatalf("expected coordinate result, got %+v", coordRes)
	}

	// Remote shop search with bus_stop skipped & duplicate merged
	refLat, refLon := 45.062, 7.678
	places := svc.SearchPlaces(context.Background(), "esselunga", &refLat, &refLon, 8, true)
	if len(places) != 2 || places[0].Kind != "poi" || !strings.Contains(places[0].Subtitle, "Supermercato") {
		t.Fatalf("unexpected places: %+v", places)
	}
	for _, p := range places {
		if p.Name == "Esselunga Fermata" {
			t.Fatalf("bus_stop should be excluded")
		}
	}

	// Reverse geocode
	rev := svc.ReverseGeocode(context.Background(), 45.0703, 7.6869, "")
	if rev.ID != "osm:555" || rev.Name != "Piazza Castello" {
		t.Fatalf("unexpected reverse geocode: %+v", rev)
	}

	// Live vehicle search
	st := store.NewSpatialStore(60_000)
	defer st.StopCleanup()
	st.Upsert(models.VehicleRecord{
		ID: "gtt:tram-4", Type: models.VehicleTram, Callsign: "Tram 4", Lat: 45.07, Lon: 7.68, UpdatedAt: time.Now().UnixMilli(),
		Meta: &models.VehicleMeta{Operator: "GTT", City: "Torino", RouteID: "4"},
	})
	vehHits := svc.SearchLiveVehicles(st, "gtt 4", &refLat, &refLon, 5)
	if len(vehHits) != 1 || vehHits[0].ID != "gtt:tram-4" {
		t.Fatalf("unexpected live vehicle hits: %+v", vehHits)
	}

	stops, routes := svc.SearchTransitOptional(context.Background(), "Castello", nil, nil, 5, 5)
	if len(stops) != 1 || len(routes) != 1 {
		t.Fatalf("unexpected optional transit search: %+v %+v", stops, routes)
	}
}

// ============================================================================
// 8. Alerts, Environment & Everyday Overlay Tests
// ============================================================================

func TestEverydayParsersServicesAndJSONShapes(t *testing.T) {
	evPoi := MapOsmEvToPOI("ev:osm:node:123", 45.07, 7.68, map[string]string{
		"operator":                  "Be Charge",
		"capacity":                  "2",
		"socket:type2_combo":        "2",
		"socket:type2_combo:output": "110 kW",
		"addr:street":               "Via Roma",
		"addr:housenumber":          "10",
	})
	if evPoi.Layer != "ev" || !strings.Contains(evPoi.Badge, "110kW") || !strings.Contains(evPoi.Badge, "2p") || evPoi.Address != "Via Roma 10" {
		t.Fatalf("unexpected EV POI: %+v", evPoi)
	}

	scPins := AggregateSensorCommunityReadings([]SensorCommunityMeasurement{
		{Location: &SensorCommunityLocation{ID: 101, Latitude: "45.07", Longitude: "7.68", Indoor: 0}, SensorDataValues: []SensorCommunityValue{{ValueType: "P2", Value: "18.5"}, {ValueType: "P1", Value: "32.0"}}, Timestamp: "2026-11-18 19:00:00"},
		{Location: &SensorCommunityLocation{ID: 101, Latitude: "45.07", Longitude: "7.68", Indoor: 0}, SensorDataValues: []SensorCommunityValue{{ValueType: "temperature", Value: "12.4"}}},
		{Location: &SensorCommunityLocation{ID: 202, Latitude: "45.08", Longitude: "7.69", Indoor: 1}, SensorDataValues: []SensorCommunityValue{{ValueType: "P2", Value: "90.0"}}},
	})
	if len(scPins) != 1 || scPins[0].ID != "air:sc:101" || scPins[0].Status != "warn" {
		t.Fatalf("unexpected Sensor.Community pins: %+v", scPins)
	}

	traffic := Parse5tTrafficXML(`<traffic_data generation_time="2026-11-18T19:10:00Z"><FDT_data lcd1="40121" Road_name="Corso Regina" direction="positive" lat="45.09" lng="7.62"><speedflow flow="480" speed="15"/></FDT_data><FDT_data lcd1="40122" Road_name="Corso Zero" lat="45.08" lng="7.63"><speedflow flow="0" speed="0"/></FDT_data></traffic_data>`)
	if len(traffic) != 1 || traffic[0].Status != "critical" || traffic[0].Badge != "15 km/h" {
		t.Fatalf("unexpected 5T traffic: %+v", traffic)
	}

	zones := Parse5tZtlXML(`<access_control_info><ztl id="1" name="ZTL Centrale"><polyline><point lat="45.06" lng="7.66"/><point lat="45.07" lng="7.67"/><point lat="45.08" lng="7.68"/></polyline></ztl></access_control_info>`)
	if len(zones) != 1 {
		t.Fatalf("expected 1 ZTL zone")
	}
	coords := zones[0].Geometry.(map[string]any)["coordinates"].([][][]float64)[0]
	if coords[0][0] != coords[len(coords)-1][0] || coords[0][1] != coords[len(coords)-1][1] {
		t.Fatalf("expected closed polygon ring, got %+v", coords)
	}

	lockers := ParseInPostPoints([]InPostPointRaw{{Name: "ITTO01", DisplayName: "Locker Centro", Type: []string{"parcel_locker"}, Status: "Operating", OpeningHours: "24/7", Location: &struct {
		Latitude  *float64 `json:"latitude"`
		Longitude *float64 `json:"longitude"`
	}{Latitude: floatPtr(45.07), Longitude: floatPtr(7.68)}}})
	if len(lockers) != 1 || lockers[0].Badge != "Locker 24/7" {
		t.Fatalf("unexpected lockers: %+v", lockers)
	}

	quakes := ParseEarthquakeFeatures([]EarthquakeFeature{{ID: "eq1", Properties: &struct {
		EventID *int64   `json:"eventId"`
		Mag     *float64 `json:"mag"`
		Place   string   `json:"place"`
		Title   string   `json:"title"`
		Time    any      `json:"time"`
		MagType string   `json:"magType"`
	}{EventID: func() *int64 { x := int64(42); return &x }(), Mag: floatPtr(4.3), Place: "Appennino"}, Geometry: &struct {
		Coordinates []float64 `json:"coordinates"`
	}{Coordinates: []float64{10.7, 44.2, 12}}}}, "INGV")
	if len(quakes) != 1 || quakes[0].Status != "critical" || quakes[0].Badge != "M4.3" {
		t.Fatalf("unexpected quakes: %+v", quakes)
	}

	eonet := ParseEONETEvents([]EonetEventRaw{{ID: "E1", Title: "Wildfire Etna", Categories: []struct {
		Title string `json:"title"`
	}{{Title: "Wildfires"}}, Geometry: []struct {
		Date        string `json:"date"`
		Type        string `json:"type"`
		Coordinates any    `json:"coordinates"`
	}{{Type: "Point", Coordinates: []float64{15.0, 37.7}, Date: "2026-11-18T12:00:00Z"}}}})
	if len(eonet) != 1 || eonet[0].Layer != "alerts" {
		t.Fatalf("unexpected eonet: %+v", eonet)
	}

	gdacs := ParseGDACSFeatures([]GdacsFeatureRaw{{Geometry: &struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	}{Type: "Point", Coordinates: []float64{12.5, 41.9}}, Properties: &struct {
		EventType       string `json:"eventtype"`
		EventID         *int64 `json:"eventid"`
		Name            string `json:"name"`
		HTMLDescription string `json:"htmldescription"`
		AlertLevel      string `json:"alertlevel"`
		Country         string `json:"country"`
		DateModified    string `json:"datemodified"`
		URL             *struct {
			Report string `json:"report"`
		} `json:"url"`
		SeverityData *struct {
			SeverityText string `json:"severitytext"`
		} `json:"severitydata"`
	}{EventType: "FL", EventID: func() *int64 { x := int64(77); return &x }(), Name: "Flood Lazio", AlertLevel: "Orange"}}})
	if len(gdacs) != 1 || gdacs[0].Status != "warn" {
		t.Fatalf("unexpected gdacs: %+v", gdacs)
	}

	aeds := ParseOpenAEDFeatures([]OpenAedFeature{{Geometry: &struct {
		Type        string    `json:"type"`
		Coordinates []float64 `json:"coordinates"`
	}{Type: "Point", Coordinates: []float64{11.72, 46.55}}, Properties: map[string]any{"@osm_id": 99, "indoor": "no", "name": "Piazza DAE"}}})
	if len(aeds) != 1 || aeds[0].Category != "aed" || aeds[0].Badge != "DAE 24h" {
		t.Fatalf("unexpected aeds: %+v", aeds)
	}

	inter := InterleaveRoundRobin([][]string{{"a1", "a2", "a3"}, {"b1"}, {"c1", "c2"}}, 5)
	if strings.Join(inter, ",") != "a1,b1,c1,a2,c2" {
		t.Fatalf("unexpected round-robin interleave: %+v", inter)
	}

	if cells := BoundsToGridCells(models.BoundingBox{MinLat: 35, MaxLat: 47, MinLon: 6, MaxLon: 18}, 0.14, 3); len(cells) != 0 {
		t.Fatalf("expected empty cells for continent zoom")
	}
	if cells := BoundsToGridCells(models.BoundingBox{MinLat: 45.0, MaxLat: 45.15, MinLon: 7.6, MaxLon: 7.75}, 0.14, 3); len(cells) == 0 || len(cells) > 3 {
		t.Fatalf("expected 1..3 cells, got %d", len(cells))
	}

	// Mocked EverydayService end-to-end (Alerts + Traffic + Environment point)
	envSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch r.URL.Path {
		case "/forecast":
			_, _ = w.Write([]byte(`{"current":{"temperature_2m":14.5,"apparent_temperature":13.2,"relative_humidity_2m":68,"precipitation":0.0,"weather_code":1,"wind_speed_10m":9.2},"daily":{"temperature_2m_max":[17.0],"temperature_2m_min":[8.0],"precipitation_probability_max":[10],"uv_index_max":[3.1]}}`))
		case "/air":
			_, _ = w.Write([]byte(`{"current":{"european_aqi":32,"pm2_5":11.2,"pm10":19.4,"nitrogen_dioxide":24.0,"ozone":45.0,"grass_pollen":18,"birch_pollen":2,"olive_pollen":0,"ragweed_pollen":0,"alder_pollen":0}}`))
		case "/arpa":
			_, _ = w.Write([]byte(`{"nome_comune":"Torino","livello_day_0":"0","colore_livello_day_0":"verde","data_day_0":"2026-11-29","messaggio":"Nessuna limitazione"}`))
		case "/sc":
			_, _ = w.Write([]byte(`[{"location":{"id":101,"latitude":"45.0705","longitude":"7.6865","indoor":0},"sensordatavalues":[{"value_type":"P2","value":"12.0"}],"timestamp":"2026-11-29T12:00:00Z"}]`))
		case "/ingv":
			_, _ = w.Write([]byte(`{"features":[{"id":"eq1","properties":{"eventId":1,"mag":2.8,"place":"Pinerolo"},"geometry":{"coordinates":[7.65,45.05,10]}}]}`))
		case "/traffic":
			_, _ = w.Write([]byte(`<traffic_data generation_time="2026-11-29T12:00:00Z"><FDT_data lcd1="1" Road_name="Corso Francia" lat="45.075" lng="7.66"><speedflow flow="300" speed="40"/></FDT_data></traffic_data>`))
		case "/ztl":
			_, _ = w.Write([]byte(`<access_control_info><ztl id="1" name="ZTL"><polyline><point lat="45.06" lng="7.66"/><point lat="45.07" lng="7.67"/><point lat="45.08" lng="7.68"/></polyline></ztl></access_control_info>`))
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer envSrv.Close()

	evSvc := NewEverydayService()
	evSvc.AirWeather = NewAirQualityWeatherService(WithEnvironmentURLs(envSrv.URL+"/sc", envSrv.URL+"/arpa", envSrv.URL+"/forecast", envSrv.URL+"/air"))
	evSvc.Alerts = NewAlertsService(WithAlertsURLs(envSrv.URL+"/ingv", envSrv.URL+"/empty", envSrv.URL+"/empty", envSrv.URL+"/empty"))
	evSvc.TrafficZtl = NewTrafficZtlService(nil, envSrv.URL+"/traffic", envSrv.URL+"/ztl")

	torinoBox := models.BoundingBox{MinLat: 45.0, MaxLat: 45.12, MinLon: 7.6, MaxLon: 7.75}
	overlay := evSvc.GetInBounds(context.Background(), torinoBox, []models.EverydayLayerKey{models.LayerAlerts, models.LayerTraffic}, EverydayQueryOptions{})
	if overlay.Total != 2 || overlay.Counts["alerts"] != 1 || overlay.Counts["traffic"] != 1 || len(overlay.ZtlZones) != 1 {
		t.Fatalf("unexpected overlay response: %+v", overlay)
	}
	if _, ok := evSvc.GetByID("alert:ingv:1"); !ok {
		t.Fatalf("expected alert:ingv:1 indexed in EverydayService")
	}

	pt := evSvc.GetEnvironmentPoint(context.Background(), 45.0703, 7.6869)
	if pt.Weather == nil || pt.AirQuality == nil || pt.Pollen == nil || pt.AntiSmog == nil || pt.NearestAirSensor == nil {
		t.Fatalf("expected complete point summary, got %+v", pt)
	}
	if pt.AntiSmog.Color != "verde" || pt.Pollen.SummaryLabel != "Moderato" || pt.NearestAirSensor.ID != "air:sc:101" {
		t.Fatalf("unexpected environment fields: antiSmog=%+v pollen=%+v sensor=%+v", pt.AntiSmog, pt.Pollen, pt.NearestAirSensor)
	}

	// Verify JSON non-null arrays on empty responses
	emptyOverlay := evSvc.GetInBounds(context.Background(), torinoBox, nil, EverydayQueryOptions{})
	rawOverlay, err := json.Marshal(emptyOverlay)
	if err != nil {
		t.Fatalf("marshal empty overlay: %v", err)
	}
	if strings.Contains(string(rawOverlay), `"items":null`) || strings.Contains(string(rawOverlay), `"ztlZones":null`) {
		t.Fatalf("expected non-null empty arrays in JSON, got %s", string(rawOverlay))
	}
}

func TestEvLockerEssentialsAndMultiLayerRoundRobin(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasPrefix(r.URL.Path, "/odh-ev"):
			_, _ = w.Write([]byte(`{"data":[{"scode":"EV1","sname":"Colonnina ODH","sactive":true,"savailable":true,"scoordinate":{"x":7.685,"y":45.072},"smetadata":{"city":"Torino","provider":"Neogy"}}]}`))
		case strings.HasPrefix(r.URL.Path, "/overpass"):
			_, _ = w.Write([]byte(`{"elements":[{"type":"node","id":11,"lat":45.071,"lon":7.681,"tags":{"amenity":"charging_station","operator":"Enel X"}},{"type":"node","id":22,"lat":45.073,"lon":7.682,"tags":{"amenity":"pharmacy","name":"Farmacia Reale","opening_hours":"24/7"}},{"type":"node","id":33,"lat":45.074,"lon":7.683,"tags":{"amenity":"drinking_water","name":"Toret"}}]}`))
		case strings.HasPrefix(r.URL.Path, "/inpost"):
			_, _ = w.Write([]byte(`{"items":[{"name":"TO01","display_name":"Locker Torino","type":["parcel_locker"],"status":"Operating","opening_hours":"24/7","location":{"latitude":45.070,"longitude":7.680}}]}`))
		case strings.HasPrefix(r.URL.Path, "/aed"):
			_, _ = w.Write([]byte(`{"features":[{"geometry":{"type":"Point","coordinates":[7.684,45.075]},"properties":{"@osm_id":888,"indoor":"no","name":"DAE Castello"}}]}`))
		case strings.HasPrefix(r.URL.Path, "/forecast"):
			_, _ = w.Write([]byte(`{"current":{"temperature_2m":16.0,"weather_code":0,"wind_speed_10m":5.0,"relative_humidity_2m":50}}`))
		case strings.HasPrefix(r.URL.Path, "/air"):
			_, _ = w.Write([]byte(`{"current":{"european_aqi":20,"pm2_5":6.0,"pm10":12.0}}`))
		case strings.HasPrefix(r.URL.Path, "/sc"):
			_, _ = w.Write([]byte(`[{"location":{"id":5,"latitude":"45.071","longitude":"7.684","indoor":0},"sensordatavalues":[{"value_type":"P2","value":"7.5"}]}]`))
		case strings.HasPrefix(r.URL.Path, "/ingv"):
			_, _ = w.Write([]byte(`{"features":[{"id":"eq9","properties":{"eventId":9,"mag":3.2,"place":"Susa"},"geometry":{"coordinates":[7.66,45.06,8]}}]}`))
		case strings.HasPrefix(r.URL.Path, "/traffic"):
			_, _ = w.Write([]byte(`<traffic_data><FDT_data lcd1="7" Road_name="Via Po" lat="45.07" lng="7.69"><speedflow flow="220" speed="28"/></FDT_data></traffic_data>`))
		case strings.HasPrefix(r.URL.Path, "/ztl"):
			_, _ = w.Write([]byte(`<access_control_info><ztl id="2" name="ZTL Po"><polyline><point lat="45.06" lng="7.67"/><point lat="45.07" lng="7.68"/><point lat="45.08" lng="7.69"/></polyline></ztl></access_control_info>`))
		default:
			_, _ = w.Write([]byte(`{}`))
		}
	}))
	defer srv.Close()

	osm := newOsmUpstreamClient(nil)
	osm.overpassURL = srv.URL + "/overpass"
	osm.nominatimBaseURL = srv.URL + "/nom"
	osm.photonBaseURL = srv.URL + "/ph"

	svc := NewEverydayService()
	svc.EV = NewEvChargerService(nil, osm, srv.URL+"/odh-ev")
	svc.Locker = NewLockerService(nil, srv.URL+"/inpost")
	svc.Essentials = NewEssentialsService(nil, osm, srv.URL+"/aed")
	svc.AirWeather = NewAirQualityWeatherService(WithEnvironmentURLs(srv.URL+"/sc", srv.URL+"/empty", srv.URL+"/forecast", srv.URL+"/air"))
	svc.Alerts = NewAlertsService(WithAlertsURLs(srv.URL+"/ingv", srv.URL+"/empty", srv.URL+"/empty", srv.URL+"/empty"))
	svc.TrafficZtl = NewTrafficZtlService(nil, srv.URL+"/traffic", srv.URL+"/ztl")

	box := models.BoundingBox{MinLat: 45.05, MaxLat: 45.09, MinLon: 7.65, MaxLon: 7.70}

	// Verify essentials subfilters
	aedOnly := svc.Essentials.GetInBounds(context.Background(), box, "aed", 20)
	if len(aedOnly) != 1 || aedOnly[0].Category != "aed" {
		t.Fatalf("expected only AED for subfilter=aed, got %+v", aedOnly)
	}

	// Verify all 6 layers combined via EverydayService
	all := svc.GetInBounds(context.Background(), box, []models.EverydayLayerKey{
		models.LayerEV, models.LayerAir, models.LayerTraffic, models.LayerLocker, models.LayerAlerts, models.LayerEssentials,
	}, EverydayQueryOptions{MaxTotal: 50})
	if all.Counts["ev"] < 2 || all.Counts["locker"] != 1 || all.Counts["alerts"] != 1 || all.Counts["traffic"] != 1 || all.Counts["essentials"] < 2 || all.Counts["air"] < 1 {
		t.Fatalf("unexpected 6-layer counts: %+v", all.Counts)
	}
	if len(all.ZtlZones) != 1 {
		t.Fatalf("expected 1 ZTL zone, got %d", len(all.ZtlZones))
	}

	// Verify GBFS multi-operator round-robin fairness & station priority
	gbfs := NewGbfsService([]GbfsOption{
		WithGbfsSystems([]GbfsSystemConfig{
			{ID: "op-a", Operator: "OpA", BrandKey: "bird", City: "Torino", CenterLat: 45.07, CenterLon: 7.68, RadiusKm: 10},
			{ID: "op-b", Operator: "OpB", BrandKey: "bikemi", City: "Torino", CenterLat: 45.07, CenterLon: 7.68, RadiusKm: 10},
		}),
	}...)
	gbfs.SeedForTest("op-a", []models.MicromobilityRecord{
		{ID: "op-a::v::1", SystemID: "op-a", Operator: "OpA", BrandKey: "bird", City: "Torino", Category: "scooter", Lat: 45.07, Lon: 7.68},
		{ID: "op-a::v::2", SystemID: "op-a", Operator: "OpA", BrandKey: "bird", City: "Torino", Category: "scooter", Lat: 45.071, Lon: 7.68},
	})
	gbfs.SeedForTest("op-b", []models.MicromobilityRecord{
		{ID: "op-b::s::empty", SystemID: "op-b", Operator: "OpB", BrandKey: "bikemi", City: "Torino", Category: "station", Lat: 45.07, Lon: 7.68, FreeBikes: intPtr(0)},
		{ID: "op-b::s::full", SystemID: "op-b", Operator: "OpB", BrandKey: "bikemi", City: "Torino", Category: "station", Lat: 45.075, Lon: 7.68, FreeBikes: intPtr(5)},
	})
	fair := gbfs.GetItemsInBounds(context.Background(), box, 10)
	if fair.Total != 4 || len(fair.Systems) != 2 {
		t.Fatalf("unexpected fair GBFS summary: %+v", fair)
	}
	// op-b active station must come ahead of op-b empty station
	var fullIdx, emptyIdx int
	for i, it := range fair.Items {
		if it.ID == "op-b::s::full" {
			fullIdx = i
		}
		if it.ID == "op-b::s::empty" {
			emptyIdx = i
		}
	}
	if fullIdx >= emptyIdx {
		t.Fatalf("expected active station before empty station: fullIdx=%d emptyIdx=%d items=%+v", fullIdx, emptyIdx, fair.Items)
	}
}
