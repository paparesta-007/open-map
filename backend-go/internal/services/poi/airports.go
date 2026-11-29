package poi

import (
	"context"
	"math"
	"sort"
	"strings"
	"sync"
	"time"

	"livetracking-backend/internal/geo"
	"livetracking-backend/internal/models"
	"livetracking-backend/internal/store"
)

// MajorAirports lists curated Italian, European, and global major airports.
var MajorAirports = []models.AirportPin{
	// Italia
	{IATA: "TRN", ICAO: "LIMF", Name: "Aeroporto di Torino-Caselle", City: "Torino", Country: "Italia", Lat: 45.2008, Lon: 7.6496},
	{IATA: "MXP", ICAO: "LIMC", Name: "Milano Malpensa", City: "Milano", Country: "Italia", Lat: 45.6301, Lon: 8.7255},
	{IATA: "LIN", ICAO: "LIML", Name: "Milano Linate", City: "Milano", Country: "Italia", Lat: 45.4451, Lon: 9.2767},
	{IATA: "BGY", ICAO: "LIME", Name: "Milano Bergamo Orio al Serio", City: "Bergamo", Country: "Italia", Lat: 45.6739, Lon: 9.7042},
	{IATA: "VRN", ICAO: "LIPX", Name: "Verona Villafranca", City: "Verona", Country: "Italia", Lat: 45.3957, Lon: 10.8885},
	{IATA: "VCE", ICAO: "LIPZ", Name: "Venezia Marco Polo", City: "Venezia", Country: "Italia", Lat: 45.5053, Lon: 12.3519},
	{IATA: "TSF", ICAO: "LIPH", Name: "Treviso Sant'Angelo", City: "Treviso", Country: "Italia", Lat: 45.6484, Lon: 12.1944},
	{IATA: "BLQ", ICAO: "LIPE", Name: "Bologna Guglielmo Marconi", City: "Bologna", Country: "Italia", Lat: 44.5354, Lon: 11.2887},
	{IATA: "GOA", ICAO: "LIMJ", Name: "Genova Cristoforo Colombo", City: "Genova", Country: "Italia", Lat: 44.4133, Lon: 8.8375},
	{IATA: "FLR", ICAO: "LIRQ", Name: "Firenze Peretola", City: "Firenze", Country: "Italia", Lat: 43.81, Lon: 11.2051},
	{IATA: "PSA", ICAO: "LIRP", Name: "Pisa Galileo Galilei", City: "Pisa", Country: "Italia", Lat: 43.6839, Lon: 10.3927},
	{IATA: "AOI", ICAO: "LIPY", Name: "Ancona Falconara", City: "Ancona", Country: "Italia", Lat: 43.6163, Lon: 13.3623},
	{IATA: "FCO", ICAO: "LIRF", Name: "Roma Fiumicino Leonardo da Vinci", City: "Roma", Country: "Italia", Lat: 41.8003, Lon: 12.2389},
	{IATA: "CIA", ICAO: "LIRA", Name: "Roma Ciampino", City: "Roma", Country: "Italia", Lat: 41.7994, Lon: 12.5949},
	{IATA: "NAP", ICAO: "LIRN", Name: "Napoli Capodichino", City: "Napoli", Country: "Italia", Lat: 40.886, Lon: 14.2908},
	{IATA: "BRI", ICAO: "LIBD", Name: "Bari Karol Wojtyla", City: "Bari", Country: "Italia", Lat: 41.1389, Lon: 16.7606},
	{IATA: "BDS", ICAO: "LIBR", Name: "Brindisi Papola Casale", City: "Brindisi", Country: "Italia", Lat: 40.6576, Lon: 17.947},
	{IATA: "SUF", ICAO: "LICA", Name: "Lamezia Terme", City: "Lamezia Terme", Country: "Italia", Lat: 38.9054, Lon: 16.2423},
	{IATA: "CTA", ICAO: "LICC", Name: "Catania Fontanarossa", City: "Catania", Country: "Italia", Lat: 37.4668, Lon: 15.0664},
	{IATA: "PMO", ICAO: "LICJ", Name: "Palermo Falcone e Borsellino", City: "Palermo", Country: "Italia", Lat: 38.176, Lon: 13.091},
	{IATA: "CAG", ICAO: "LIEE", Name: "Cagliari Elmas", City: "Cagliari", Country: "Italia", Lat: 39.2515, Lon: 9.0543},
	{IATA: "OLB", ICAO: "LIEO", Name: "Olbia Costa Smeralda", City: "Olbia", Country: "Italia", Lat: 40.8987, Lon: 9.5176},
	// Europa & UK
	{IATA: "LHR", ICAO: "EGLL", Name: "London Heathrow", City: "Londra", Country: "Regno Unito", Lat: 51.47, Lon: -0.4543},
	{IATA: "LGW", ICAO: "EGKK", Name: "London Gatwick", City: "Londra", Country: "Regno Unito", Lat: 51.1537, Lon: -0.1821},
	{IATA: "STN", ICAO: "EGSS", Name: "London Stansted", City: "Londra", Country: "Regno Unito", Lat: 51.885, Lon: 0.235},
	{IATA: "LCY", ICAO: "EGLC", Name: "London City", City: "Londra", Country: "Regno Unito", Lat: 51.5053, Lon: 0.0553},
	{IATA: "CDG", ICAO: "LFPG", Name: "Paris Charles de Gaulle", City: "Parigi", Country: "Francia", Lat: 49.0097, Lon: 2.5479},
	{IATA: "ORY", ICAO: "LFPO", Name: "Paris Orly", City: "Parigi", Country: "Francia", Lat: 48.7233, Lon: 2.3794},
	{IATA: "NCE", ICAO: "LFMN", Name: "Nice Cote d'Azur", City: "Nizza", Country: "Francia", Lat: 43.6584, Lon: 7.2159},
	{IATA: "LYS", ICAO: "LFLL", Name: "Lyon Saint-Exupery", City: "Lione", Country: "Francia", Lat: 45.7256, Lon: 5.0811},
	{IATA: "MAD", ICAO: "LEMD", Name: "Madrid Barajas", City: "Madrid", Country: "Spagna", Lat: 40.4719, Lon: -3.5626},
	{IATA: "BCN", ICAO: "LEBL", Name: "Barcelona El Prat", City: "Barcellona", Country: "Spagna", Lat: 41.2971, Lon: 2.0785},
	{IATA: "PMI", ICAO: "LEPA", Name: "Palma de Mallorca", City: "Palma", Country: "Spagna", Lat: 39.5517, Lon: 2.7388},
	{IATA: "FRA", ICAO: "EDDF", Name: "Frankfurt am Main", City: "Francoforte", Country: "Germania", Lat: 50.0379, Lon: 8.5622},
	{IATA: "MUC", ICAO: "EDDM", Name: "Munich Franz Josef Strauss", City: "Monaco di Baviera", Country: "Germania", Lat: 48.3538, Lon: 11.7861},
	{IATA: "BER", ICAO: "EDDB", Name: "Berlin Brandenburg", City: "Berlino", Country: "Germania", Lat: 52.3667, Lon: 13.5033},
	{IATA: "AMS", ICAO: "EHAM", Name: "Amsterdam Schiphol", City: "Amsterdam", Country: "Paesi Bassi", Lat: 52.3105, Lon: 4.7683},
	{IATA: "BRU", ICAO: "EBBR", Name: "Brussels Zaventem", City: "Bruxelles", Country: "Belgio", Lat: 50.9014, Lon: 4.4844},
	{IATA: "ZRH", ICAO: "LSZH", Name: "Zurich Airport", City: "Zurigo", Country: "Svizzera", Lat: 47.4647, Lon: 8.5492},
	{IATA: "GVA", ICAO: "LSGG", Name: "Geneva Airport", City: "Ginevra", Country: "Svizzera", Lat: 46.2381, Lon: 6.109},
	{IATA: "VIE", ICAO: "LOWW", Name: "Vienna International", City: "Vienna", Country: "Austria", Lat: 48.1103, Lon: 16.5697},
	{IATA: "HEL", ICAO: "EFHK", Name: "Helsinki-Vantaa", City: "Helsinki", Country: "Finlandia", Lat: 60.3172, Lon: 24.9633},
	{IATA: "ARN", ICAO: "ESSA", Name: "Stockholm Arlanda", City: "Stoccolma", Country: "Svezia", Lat: 59.6519, Lon: 17.9186},
	{IATA: "OSL", ICAO: "ENGM", Name: "Oslo Gardermoen", City: "Oslo", Country: "Norvegia", Lat: 60.1939, Lon: 11.1004},
	{IATA: "CPH", ICAO: "EKCH", Name: "Copenhagen Kastrup", City: "Copenaghen", Country: "Danimarca", Lat: 55.618, Lon: 12.6508},
	{IATA: "LIS", ICAO: "LPPT", Name: "Lisbon Humberto Delgado", City: "Lisbona", Country: "Portogallo", Lat: 38.7813, Lon: -9.1359},
	{IATA: "DUB", ICAO: "EIDW", Name: "Dublin Airport", City: "Dublino", Country: "Irlanda", Lat: 53.4213, Lon: -6.2701},
	{IATA: "ATH", ICAO: "LGAV", Name: "Athens Eleftherios Venizelos", City: "Atene", Country: "Grecia", Lat: 37.9364, Lon: 23.9445},
	{IATA: "IST", ICAO: "LTFM", Name: "Istanbul Airport", City: "Istanbul", Country: "Turchia", Lat: 41.2753, Lon: 28.7519},
	// Nord America, Golfo & Asia
	{IATA: "JFK", ICAO: "KJFK", Name: "New York John F. Kennedy", City: "New York", Country: "USA", Lat: 40.6413, Lon: -73.7781},
	{IATA: "EWR", ICAO: "KEWR", Name: "Newark Liberty International", City: "New York", Country: "USA", Lat: 40.6895, Lon: -74.1745},
	{IATA: "LGA", ICAO: "KLGA", Name: "New York LaGuardia", City: "New York", Country: "USA", Lat: 40.7769, Lon: -73.874},
	{IATA: "BOS", ICAO: "KBOS", Name: "Boston Logan International", City: "Boston", Country: "USA", Lat: 42.3656, Lon: -71.0096},
	{IATA: "LAX", ICAO: "KLAX", Name: "Los Angeles International", City: "Los Angeles", Country: "USA", Lat: 33.9416, Lon: -118.4085},
	{IATA: "ORD", ICAO: "KORD", Name: "Chicago O'Hare", City: "Chicago", Country: "USA", Lat: 41.9742, Lon: -87.9073},
	{IATA: "MIA", ICAO: "KMIA", Name: "Miami International", City: "Miami", Country: "USA", Lat: 25.7959, Lon: -80.287},
	{IATA: "DXB", ICAO: "OMDB", Name: "Dubai International", City: "Dubai", Country: "UAE", Lat: 25.2532, Lon: 55.3657},
	{IATA: "DOH", ICAO: "OTHH", Name: "Doha Hamad International", City: "Doha", Country: "Qatar", Lat: 25.2731, Lon: 51.6081},
	{IATA: "HND", ICAO: "RJTT", Name: "Tokyo Haneda", City: "Tokyo", Country: "Giappone", Lat: 35.5494, Lon: 139.7798},
	{IATA: "NRT", ICAO: "RJAA", Name: "Tokyo Narita", City: "Tokyo", Country: "Giappone", Lat: 35.772, Lon: 140.3929},
	{IATA: "SIN", ICAO: "WSSS", Name: "Singapore Changi", City: "Singapore", Country: "Singapore", Lat: 1.3644, Lon: 103.9915},
}

var airportsByCode = func() map[string]models.AirportPin {
	m := make(map[string]models.AirportPin, len(MajorAirports)*2)
	for _, ap := range MajorAirports {
		m[strings.ToUpper(ap.IATA)] = ap
		m[strings.ToUpper(ap.ICAO)] = ap
	}
	return m
}()

func angularDiffDegrees(a, b float64) float64 {
	diff := math.Mod(math.Mod(a-b, 360.0)+540.0, 360.0) - 180.0
	return math.Abs(diff)
}

// AirportService provides static airport pins, text search, and live flight departure/arrival boards.
type AirportService struct {
	flightEnrichment *FlightEnrichmentService
	defaultStore     *store.SpatialStore
}

// NewAirportService creates an AirportService backed by FlightEnrichmentService and an optional default SpatialStore.
func NewAirportService(flightEnrichment *FlightEnrichmentService, defaultStore ...*store.SpatialStore) *AirportService {
	var st *store.SpatialStore
	if len(defaultStore) > 0 {
		st = defaultStore[0]
	}
	return &AirportService{
		flightEnrichment: flightEnrichment,
		defaultStore:     st,
	}
}

// FindAirport resolves an airport by IATA or ICAO code (case-insensitive).
func (s *AirportService) FindAirport(code string) (models.AirportPin, bool) {
	ap, ok := airportsByCode[strings.ToUpper(strings.TrimSpace(code))]
	return ap, ok
}

// GetAirportsInBounds returns all major airports within the given bounding box.
func (s *AirportService) GetAirportsInBounds(bbox models.BoundingBox) []models.AirportPin {
	out := make([]models.AirportPin, 0, 8)
	for _, ap := range MajorAirports {
		if geo.BBoxContains(bbox, ap.Lat, ap.Lon) {
			out = append(out, ap)
		}
	}
	return out
}

// SearchAirports searches major airports by IATA, ICAO, city, or airport name.
func (s *AirportService) SearchAirports(query string, limit int) []models.AirportPin {
	if limit <= 0 {
		limit = 5
	}
	q := strings.ToLower(strings.TrimSpace(query))
	if q == "" {
		return []models.AirportPin{}
	}
	out := make([]models.AirportPin, 0, limit)
	for _, ap := range MajorAirports {
		if strings.Contains(strings.ToLower(ap.IATA), q) ||
			strings.Contains(strings.ToLower(ap.ICAO), q) ||
			strings.Contains(strings.ToLower(ap.City), q) ||
			strings.Contains(strings.ToLower(ap.Name), q) {
			out = append(out, ap)
			if len(out) >= limit {
				break
			}
		}
	}
	return out
}

// GetAirportBoard builds live arrival and departure boards for an airport using nearby tracked aircraft.
func (s *AirportService) GetAirportBoard(
	ctx context.Context,
	code string,
	st *store.SpatialStore,
) (*models.AirportBoardResponse, bool) {
	if ctx == nil {
		ctx = context.Background()
	}
	airport, ok := s.FindAirport(code)
	if !ok {
		return nil, false
	}
	if st == nil {
		st = s.defaultStore
	}

	departures := []models.AirportBoardFlight{}
	arrivals := []models.AirportBoardFlight{}

	if st == nil {
		return &models.AirportBoardResponse{
			Airport:    airport,
			Departures: departures,
			Arrivals:   arrivals,
			UpdatedAt:  time.Now().UnixMilli(),
		}, true
	}

	bbox := models.BoundingBox{
		MinLat: airport.Lat - 1.6,
		MaxLat: airport.Lat + 1.6,
		MinLon: airport.Lon - 2.2,
		MaxLon: airport.Lon + 2.2,
	}
	nearby := st.QueryBBox(bbox, []models.VehicleType{models.VehicleAircraft}, 120, "", false)

	type candidate struct {
		v     models.VehicleRecord
		distM float64
	}
	ranked := make([]candidate, 0, len(nearby))
	for _, v := range nearby {
		if v.Meta != nil && v.Meta.IsHelicopter != nil && *v.Meta.IsHelicopter {
			continue
		}
		ranked = append(ranked, candidate{
			v:     v,
			distM: geo.HaversineMeters(airport.Lat, airport.Lon, v.Lat, v.Lon),
		})
	}
	sort.Slice(ranked, func(i, j int) bool {
		return ranked[i].distM < ranked[j].distM
	})
	if len(ranked) > 24 {
		ranked = ranked[:24]
	}

	type enrichedCandidate struct {
		v     models.VehicleRecord
		distM float64
		route *models.VehicleRouteDetails
	}
	enriched := make([]enrichedCandidate, len(ranked))
	var wg sync.WaitGroup
	for i, cand := range ranked {
		enriched[i] = enrichedCandidate{v: cand.v, distM: cand.distM}
		if s.flightEnrichment != nil {
			wg.Add(1)
			go func(idx int, rec models.VehicleRecord) {
				defer wg.Done()
				details := s.flightEnrichment.BuildEnrichedFlightRoute(ctx, rec, nil)
				enriched[idx].route = &details
			}(i, cand.v)
		}
	}
	wg.Wait()

	nowMs := time.Now().UnixMilli()
	for _, item := range enriched {
		v := item.v
		distKm := math.Round(item.distM / 1000.0)
		speedKts := math.Round(v.Speed * 1.94384)
		var etaMs *int64
		if v.Speed > 20 {
			val := nowMs + int64(math.Round((item.distM/v.Speed)*1000.0))
			etaMs = &val
		}

		var fi *models.AircraftFlightInfo
		if item.route != nil {
			fi = item.route.FlightInfo
		}

		var origCode, destCode string
		if fi != nil && fi.OriginAirport != nil {
			origCode = firstNonEmpty(fi.OriginAirport.IATA, fi.OriginAirport.ICAO)
		}
		if origCode == "" && v.Meta != nil {
			origCode = v.Meta.Origin
		}
		if fi != nil && fi.DestinationAirport != nil {
			destCode = firstNonEmpty(fi.DestinationAirport.IATA, fi.DestinationAirport.ICAO)
		}
		if destCode == "" && v.Meta != nil {
			destCode = v.Meta.Destination
		}

		matchesOrig := strings.EqualFold(origCode, airport.IATA) || strings.EqualFold(origCode, airport.ICAO)
		matchesDest := strings.EqualFold(destCode, airport.IATA) || strings.EqualFold(destCode, airport.ICAO)

		bearingToAp := geo.ComputeBearingDegrees(v.Lat, v.Lon, airport.Lat, airport.Lon)
		headingTowardAp := angularDiffDegrees(v.Heading, bearingToAp) < 42
		headingAwayFromAp := angularDiffDegrees(v.Heading, math.Mod(bearingToAp+180.0, 360.0)) < 45

		callsign := v.Callsign
		var airline, modelName, reg string
		var acSize models.AircraftSizeCategory
		if v.Meta != nil {
			modelName = v.Meta.AircraftType
			acSize = v.Meta.AircraftSize
			reg = v.Meta.Registration
		}
		if fi != nil {
			if fi.CallsignIATA != "" {
				callsign = fi.CallsignIATA
			}
			airline = fi.Airline
			if fi.AircraftModel != "" {
				modelName = fi.AircraftModel
			}
			if fi.Registration != "" {
				reg = fi.Registration
			}
		}

		common := models.AirportBoardFlight{
			VehicleID:     v.ID,
			Callsign:      callsign,
			Airline:       airline,
			AircraftModel: modelName,
			AircraftSize:  acSize,
			Registration:  reg,
			AltitudeM:     math.Round(v.Altitude),
			SpeedKts:      speedKts,
			DistanceKm:    distKm,
			ETAMs:         etaMs,
		}

		if matchesDest || (!matchesOrig && distKm <= 65 && v.Altitude < 4_200 && headingTowardAp) {
			if fi != nil && fi.OriginAirport != nil {
				common.RemoteIATA = fi.OriginAirport.IATA
				common.RemoteICAO = fi.OriginAirport.ICAO
				common.RemoteCity = fi.OriginAirport.City
				common.RemoteName = fi.OriginAirport.Name
			}
			if distKm <= 3 && v.Altitude < 120 {
				common.Status = "landed"
			} else if distKm <= 45 {
				common.Status = "in_approach"
			} else {
				common.Status = "en_route"
			}
			arrivals = append(arrivals, common)
		} else if matchesOrig || (!matchesDest && distKm <= 55 && v.Altitude < 4_200 && headingAwayFromAp) {
			if fi != nil && fi.DestinationAirport != nil {
				common.RemoteIATA = fi.DestinationAirport.IATA
				common.RemoteICAO = fi.DestinationAirport.ICAO
				common.RemoteCity = fi.DestinationAirport.City
				common.RemoteName = fi.DestinationAirport.Name
			}
			common.ETAMs = nil
			if distKm <= 45 {
				common.Status = "departing"
			} else {
				common.Status = "en_route"
			}
			departures = append(departures, common)
		}
	}

	sort.Slice(arrivals, func(i, j int) bool {
		return arrivals[i].DistanceKm < arrivals[j].DistanceKm
	})
	sort.Slice(departures, func(i, j int) bool {
		return departures[i].DistanceKm < departures[j].DistanceKm
	})

	return &models.AirportBoardResponse{
		Airport:    airport,
		Departures: departures,
		Arrivals:   arrivals,
		UpdatedAt:  nowMs,
	}, true
}
