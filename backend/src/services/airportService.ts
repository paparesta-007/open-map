import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  AirportBoardFlight,
  AirportBoardResponse,
  AirportPin,
  BoundingBox,
  VehicleRecord,
} from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';
import type { FlightEnrichmentService } from './flightEnrichmentService.js';

export const MAJOR_AIRPORTS: AirportPin[] = [
  // Italia
  { iata: 'TRN', icao: 'LIMF', name: 'Aeroporto di Torino-Caselle', city: 'Torino', country: 'Italia', lat: 45.2008, lon: 7.6496 },
  { iata: 'MXP', icao: 'LIMC', name: 'Milano Malpensa', city: 'Milano', country: 'Italia', lat: 45.6301, lon: 8.7255 },
  { iata: 'LIN', icao: 'LIML', name: 'Milano Linate', city: 'Milano', country: 'Italia', lat: 45.4451, lon: 9.2767 },
  { iata: 'BGY', icao: 'LIME', name: 'Milano Bergamo Orio al Serio', city: 'Bergamo', country: 'Italia', lat: 45.6739, lon: 9.7042 },
  { iata: 'VRN', icao: 'LIPX', name: 'Verona Villafranca', city: 'Verona', country: 'Italia', lat: 45.3957, lon: 10.8885 },
  { iata: 'VCE', icao: 'LIPZ', name: 'Venezia Marco Polo', city: 'Venezia', country: 'Italia', lat: 45.5053, lon: 12.3519 },
  { iata: 'TSF', icao: 'LIPH', name: 'Treviso Sant\'Angelo', city: 'Treviso', country: 'Italia', lat: 45.6484, lon: 12.1944 },
  { iata: 'BLQ', icao: 'LIPE', name: 'Bologna Guglielmo Marconi', city: 'Bologna', country: 'Italia', lat: 44.5354, lon: 11.2887 },
  { iata: 'GOA', icao: 'LIMJ', name: 'Genova Cristoforo Colombo', city: 'Genova', country: 'Italia', lat: 44.4133, lon: 8.8375 },
  { iata: 'FLR', icao: 'LIRQ', name: 'Firenze Peretola', city: 'Firenze', country: 'Italia', lat: 43.81, lon: 11.2051 },
  { iata: 'PSA', icao: 'LIRP', name: 'Pisa Galileo Galilei', city: 'Pisa', country: 'Italia', lat: 43.6839, lon: 10.3927 },
  { iata: 'AOI', icao: 'LIPY', name: 'Ancona Falconara', city: 'Ancona', country: 'Italia', lat: 43.6163, lon: 13.3623 },
  { iata: 'FCO', icao: 'LIRF', name: 'Roma Fiumicino Leonardo da Vinci', city: 'Roma', country: 'Italia', lat: 41.8003, lon: 12.2389 },
  { iata: 'CIA', icao: 'LIRA', name: 'Roma Ciampino', city: 'Roma', country: 'Italia', lat: 41.7994, lon: 12.5949 },
  { iata: 'NAP', icao: 'LIRN', name: 'Napoli Capodichino', city: 'Napoli', country: 'Italia', lat: 40.886, lon: 14.2908 },
  { iata: 'BRI', icao: 'LIBD', name: 'Bari Karol Wojtyla', city: 'Bari', country: 'Italia', lat: 41.1389, lon: 16.7606 },
  { iata: 'BDS', icao: 'LIBR', name: 'Brindisi Papola Casale', city: 'Brindisi', country: 'Italia', lat: 40.6576, lon: 17.947 },
  { iata: 'SUF', icao: 'LICA', name: 'Lamezia Terme', city: 'Lamezia Terme', country: 'Italia', lat: 38.9054, lon: 16.2423 },
  { iata: 'CTA', icao: 'LICC', name: 'Catania Fontanarossa', city: 'Catania', country: 'Italia', lat: 37.4668, lon: 15.0664 },
  { iata: 'PMO', icao: 'LICJ', name: 'Palermo Falcone e Borsellino', city: 'Palermo', country: 'Italia', lat: 38.176, lon: 13.091 },
  { iata: 'CAG', icao: 'LIEE', name: 'Cagliari Elmas', city: 'Cagliari', country: 'Italia', lat: 39.2515, lon: 9.0543 },
  { iata: 'OLB', icao: 'LIEO', name: 'Olbia Costa Smeralda', city: 'Olbia', country: 'Italia', lat: 40.8987, lon: 9.5176 },
  // Europa & UK
  { iata: 'LHR', icao: 'EGLL', name: 'London Heathrow', city: 'Londra', country: 'Regno Unito', lat: 51.47, lon: -0.4543 },
  { iata: 'LGW', icao: 'EGKK', name: 'London Gatwick', city: 'Londra', country: 'Regno Unito', lat: 51.1537, lon: -0.1821 },
  { iata: 'STN', icao: 'EGSS', name: 'London Stansted', city: 'Londra', country: 'Regno Unito', lat: 51.885, lon: 0.235 },
  { iata: 'LCY', icao: 'EGLC', name: 'London City', city: 'Londra', country: 'Regno Unito', lat: 51.5053, lon: 0.0553 },
  { iata: 'CDG', icao: 'LFPG', name: 'Paris Charles de Gaulle', city: 'Parigi', country: 'Francia', lat: 49.0097, lon: 2.5479 },
  { iata: 'ORY', icao: 'LFPO', name: 'Paris Orly', city: 'Parigi', country: 'Francia', lat: 48.7233, lon: 2.3794 },
  { iata: 'NCE', icao: 'LFMN', name: 'Nice Cote d\'Azur', city: 'Nizza', country: 'Francia', lat: 43.6584, lon: 7.2159 },
  { iata: 'LYS', icao: 'LFLL', name: 'Lyon Saint-Exupery', city: 'Lione', country: 'Francia', lat: 45.7256, lon: 5.0811 },
  { iata: 'MAD', icao: 'LEMD', name: 'Madrid Barajas', city: 'Madrid', country: 'Spagna', lat: 40.4719, lon: -3.5626 },
  { iata: 'BCN', icao: 'LEBL', name: 'Barcelona El Prat', city: 'Barcellona', country: 'Spagna', lat: 41.2971, lon: 2.0785 },
  { iata: 'PMI', icao: 'LEPA', name: 'Palma de Mallorca', city: 'Palma', country: 'Spagna', lat: 39.5517, lon: 2.7388 },
  { iata: 'FRA', icao: 'EDDF', name: 'Frankfurt am Main', city: 'Francoforte', country: 'Germania', lat: 50.0379, lon: 8.5622 },
  { iata: 'MUC', icao: 'EDDM', name: 'Munich Franz Josef Strauss', city: 'Monaco di Baviera', country: 'Germania', lat: 48.3538, lon: 11.7861 },
  { iata: 'BER', icao: 'EDDB', name: 'Berlin Brandenburg', city: 'Berlino', country: 'Germania', lat: 52.3667, lon: 13.5033 },
  { iata: 'AMS', icao: 'EHAM', name: 'Amsterdam Schiphol', city: 'Amsterdam', country: 'Paesi Bassi', lat: 52.3105, lon: 4.7683 },
  { iata: 'BRU', icao: 'EBBR', name: 'Brussels Zaventem', city: 'Bruxelles', country: 'Belgio', lat: 50.9014, lon: 4.4844 },
  { iata: 'ZRH', icao: 'LSZH', name: 'Zurich Airport', city: 'Zurigo', country: 'Svizzera', lat: 47.4647, lon: 8.5492 },
  { iata: 'GVA', icao: 'LSGG', name: 'Geneva Airport', city: 'Ginevra', country: 'Svizzera', lat: 46.2381, lon: 6.109 },
  { iata: 'VIE', icao: 'LOWW', name: 'Vienna International', city: 'Vienna', country: 'Austria', lat: 48.1103, lon: 16.5697 },
  { iata: 'HEL', icao: 'EFHK', name: 'Helsinki-Vantaa', city: 'Helsinki', country: 'Finlandia', lat: 60.3172, lon: 24.9633 },
  { iata: 'ARN', icao: 'ESSA', name: 'Stockholm Arlanda', city: 'Stoccolma', country: 'Svezia', lat: 59.6519, lon: 17.9186 },
  { iata: 'OSL', icao: 'ENGM', name: 'Oslo Gardermoen', city: 'Oslo', country: 'Norvegia', lat: 60.1939, lon: 11.1004 },
  { iata: 'CPH', icao: 'EKCH', name: 'Copenhagen Kastrup', city: 'Copenaghen', country: 'Danimarca', lat: 55.618, lon: 12.6508 },
  { iata: 'LIS', icao: 'LPPT', name: 'Lisbon Humberto Delgado', city: 'Lisbona', country: 'Portogallo', lat: 38.7813, lon: -9.1359 },
  { iata: 'DUB', icao: 'EIDW', name: 'Dublin Airport', city: 'Dublino', country: 'Irlanda', lat: 53.4213, lon: -6.2701 },
  { iata: 'ATH', icao: 'LGAV', name: 'Athens Eleftherios Venizelos', city: 'Atene', country: 'Grecia', lat: 37.9364, lon: 23.9445 },
  { iata: 'IST', icao: 'LTFM', name: 'Istanbul Airport', city: 'Istanbul', country: 'Turchia', lat: 41.2753, lon: 28.7519 },
  // Nord America, Golfo & Asia
  { iata: 'JFK', icao: 'KJFK', name: 'New York John F. Kennedy', city: 'New York', country: 'USA', lat: 40.6413, lon: -73.7781 },
  { iata: 'EWR', icao: 'KEWR', name: 'Newark Liberty International', city: 'New York', country: 'USA', lat: 40.6895, lon: -74.1745 },
  { iata: 'LGA', icao: 'KLGA', name: 'New York LaGuardia', city: 'New York', country: 'USA', lat: 40.7769, lon: -73.874 },
  { iata: 'BOS', icao: 'KBOS', name: 'Boston Logan International', city: 'Boston', country: 'USA', lat: 42.3656, lon: -71.0096 },
  { iata: 'LAX', icao: 'KLAX', name: 'Los Angeles International', city: 'Los Angeles', country: 'USA', lat: 33.9416, lon: -118.4085 },
  { iata: 'ORD', icao: 'KORD', name: 'Chicago O\'Hare', city: 'Chicago', country: 'USA', lat: 41.9742, lon: -87.9073 },
  { iata: 'MIA', icao: 'KMIA', name: 'Miami International', city: 'Miami', country: 'USA', lat: 25.7959, lon: -80.287 },
  { iata: 'DXB', icao: 'OMDB', name: 'Dubai International', city: 'Dubai', country: 'UAE', lat: 25.2532, lon: 55.3657 },
  { iata: 'DOH', icao: 'OTHH', name: 'Doha Hamad International', city: 'Doha', country: 'Qatar', lat: 25.2731, lon: 51.6081 },
  { iata: 'HND', icao: 'RJTT', name: 'Tokyo Haneda', city: 'Tokyo', country: 'Giappone', lat: 35.5494, lon: 139.7798 },
  { iata: 'NRT', icao: 'RJAA', name: 'Tokyo Narita', city: 'Tokyo', country: 'Giappone', lat: 35.772, lon: 140.3929 },
  { iata: 'SIN', icao: 'WSSS', name: 'Singapore Changi', city: 'Singapore', country: 'Singapore', lat: 1.3644, lon: 103.9915 },
];

const BY_CODE = new Map<string, AirportPin>();
for (const ap of MAJOR_AIRPORTS) {
  BY_CODE.set(ap.iata.toUpperCase(), ap);
  BY_CODE.set(ap.icao.toUpperCase(), ap);
}

function angularDiffDegrees(a: number, b: number): number {
  const diff = Math.abs((((a - b) % 360) + 540) % 360 - 180);
  return diff;
}

export class AirportService {
  private readonly store: InMemorySpatialStore;
  private readonly flightEnrichment: FlightEnrichmentService;
  private readonly boardCache = new Map<string, { data: AirportBoardResponse; expiresAt: number }>();
  private readonly inFlightBoard = new Map<string, Promise<AirportBoardResponse | null>>();

  constructor(store: InMemorySpatialStore, flightEnrichment: FlightEnrichmentService) {
    this.store = store;
    this.flightEnrichment = flightEnrichment;
  }

  findAirport(code: string): AirportPin | undefined {
    return BY_CODE.get(code.trim().toUpperCase());
  }

  getAirportsInBounds(bbox: BoundingBox): AirportPin[] {
    return MAJOR_AIRPORTS.filter(
      (ap) =>
        ap.lat >= bbox.minLat &&
        ap.lat <= bbox.maxLat &&
        ap.lon >= bbox.minLon &&
        ap.lon <= bbox.maxLon,
    );
  }

  searchAirports(query: string, limit = 5): AirportPin[] {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const results: AirportPin[] = [];
    for (const ap of MAJOR_AIRPORTS) {
      if (
        ap.iata.toLowerCase().includes(q) ||
        ap.icao.toLowerCase().includes(q) ||
        ap.city.toLowerCase().includes(q) ||
        ap.name.toLowerCase().includes(q)
      ) {
        results.push(ap);
        if (results.length >= limit) break;
      }
    }
    return results;
  }

  async getAirportBoard(code: string): Promise<AirportBoardResponse | null> {
    const airport = this.findAirport(code);
    if (!airport) return null;

    const cacheKey = airport.iata;
    const cached = this.boardCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const inflight = this.inFlightBoard.get(cacheKey);
    if (inflight) return inflight;

    const promise = (async (): Promise<AirportBoardResponse | null> => {
      // Inspect live tracked aircraft within ~180 km around the airport
      const bbox: BoundingBox = {
        minLat: airport.lat - 1.6,
        maxLat: airport.lat + 1.6,
        minLon: airport.lon - 2.2,
        maxLon: airport.lon + 2.2,
      };

      const nearby = this.store.queryBBox(bbox, ['aircraft'], 120);
      const ranked: Array<{ v: VehicleRecord; distM: number }> = [];
      for (const v of nearby) {
        if (v.meta?.isHelicopter) continue;
        const distM = haversineDistanceMeters(airport.lat, airport.lon, v.lat, v.lon);
        ranked.push({ v, distM });
      }
      ranked.sort((a, b) => a.distM - b.distM);

      // Enrich top 24 closest commercial aircraft with bounded concurrency (skip photos & SLERP)
      const candidates = ranked.slice(0, 24);
      const enrichments: Array<{
        v: VehicleRecord;
        distM: number;
        route: { flightInfo?: Record<string, any> } | null;
      }> = new Array(candidates.length);
      let cursor = 0;
      const workerCount = Math.min(6, candidates.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < candidates.length) {
            const idx = cursor++;
            const { v, distM } = candidates[idx];
            const route =
              typeof this.flightEnrichment.lookupFlightSummary === 'function'
                ? await this.flightEnrichment.lookupFlightSummary(v).catch(() => null)
                : await this.flightEnrichment.buildEnrichedFlightRoute(v, []).catch(() => null);
            enrichments[idx] = { v, distM, route };
          }
        }),
      );

    const departures: AirportBoardFlight[] = [];
    const arrivals: AirportBoardFlight[] = [];

    for (const { v, distM, route } of enrichments) {
      const distKm = Math.round(distM / 1000);
      const fi = route?.flightInfo;
      const speedKts = Math.round(v.speed * 1.94384);
      const etaMs =
        v.speed > 20 ? Date.now() + Math.round((distM / v.speed) * 1000) : undefined;

      const origCode = fi?.originAirport?.iata || fi?.originAirport?.icao || v.meta?.origin || '';
      const destCode = fi?.destinationAirport?.iata || fi?.destinationAirport?.icao || v.meta?.destination || '';
      const matchesOrig =
        origCode.toUpperCase() === airport.iata || origCode.toUpperCase() === airport.icao;
      const matchesDest =
        destCode.toUpperCase() === airport.iata || destCode.toUpperCase() === airport.icao;

      const bearingToAp = computeBearingDegrees(v.lat, v.lon, airport.lat, airport.lon);
      const headingTowardAp = angularDiffDegrees(v.heading, bearingToAp) < 42;
      const headingAwayFromAp = angularDiffDegrees(v.heading, (bearingToAp + 180) % 360) < 45;

      const common: Omit<AirportBoardFlight, 'status'> = {
        vehicleId: v.id,
        callsign: fi?.callsignIata || v.callsign,
        airline: fi?.airline,
        aircraftModel: fi?.aircraftModel || v.meta?.aircraftType,
        aircraftSize: v.meta?.aircraftSize,
        registration: fi?.registration || v.meta?.registration,
        altitudeM: Math.round(v.altitude),
        speedKts,
        distanceKm: distKm,
        etaMs,
      };

      if (matchesDest || (!matchesOrig && distKm <= 65 && v.altitude < 4_200 && headingTowardAp)) {
        arrivals.push({
          ...common,
          remoteIata: fi?.originAirport?.iata,
          remoteIcao: fi?.originAirport?.icao,
          remoteCity: fi?.originAirport?.city,
          remoteName: fi?.originAirport?.name,
          status: distKm <= 3 && v.altitude < 120 ? 'landed' : distKm <= 45 ? 'in_approach' : 'en_route',
        });
      } else if (
        matchesOrig ||
        (!matchesDest && distKm <= 55 && v.altitude < 4_200 && headingAwayFromAp)
      ) {
        departures.push({
          ...common,
          remoteIata: fi?.destinationAirport?.iata,
          remoteIcao: fi?.destinationAirport?.icao,
          remoteCity: fi?.destinationAirport?.city,
          remoteName: fi?.destinationAirport?.name,
          etaMs: undefined,
          status: distKm <= 45 ? 'departing' : 'en_route',
        });
      }
    }

    arrivals.sort((a, b) => a.distanceKm - b.distanceKm);
    departures.sort((a, b) => a.distanceKm - b.distanceKm);

      const board: AirportBoardResponse = {
        airport,
        departures,
        arrivals,
        updatedAt: Date.now(),
      };
      if (this.boardCache.size >= 40) {
        const oldest = this.boardCache.keys().next().value;
        if (oldest !== undefined) this.boardCache.delete(oldest);
      }
      this.boardCache.set(cacheKey, { data: board, expiresAt: Date.now() + 15_000 });
      return board;
    })();

    this.inFlightBoard.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlightBoard.delete(cacheKey);
    }
  }
}
