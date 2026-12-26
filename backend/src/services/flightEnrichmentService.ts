import type {
  AircraftFlightInfo,
  FlightAirportInfo,
  VehicleRecord,
  VehicleRouteDetails,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';

const USER_AGENT = 'GlobalTransit3D/1.0 (+https://github.com/global-transit-3d)';
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const MAX_CACHE_ENTRIES = 400;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const EARTH_RADIUS_M = 6_371_000;

interface CachedEntry<T> {
  value: T;
  expiresAt: number;
}

interface RawAirframeData {
  manufacturer?: string;
  model?: string;
  registration?: string;
  owner?: string;
  country?: string;
  photoUrl?: string;
  photoThumbUrl?: string;
  photoAuthor?: string;
  photoLink?: string;
  photos?: Array<{ url: string; thumbUrl?: string; author?: string; link?: string }>;
}

interface RawCallsignRoute {
  airline?: string;
  callsignIata?: string;
  callsignIcao?: string;
  origin?: FlightAirportInfo;
  destination?: FlightAirportInfo;
}

function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Spherical linear interpolation (slerp) along a great-circle arc on Earth.
 */
export function interpolateGreatCircle(
  lat1Deg: number,
  lon1Deg: number,
  lat2Deg: number,
  lon2Deg: number,
  segments = 32,
): Array<[number, number]> {
  const lat1 = lat1Deg * DEG_TO_RAD;
  const lon1 = lon1Deg * DEG_TO_RAD;
  const lat2 = lat2Deg * DEG_TO_RAD;
  const lon2 = lon2Deg * DEG_TO_RAD;

  const x1 = Math.cos(lat1) * Math.cos(lon1);
  const y1 = Math.cos(lat1) * Math.sin(lon1);
  const z1 = Math.sin(lat1);

  const x2 = Math.cos(lat2) * Math.cos(lon2);
  const y2 = Math.cos(lat2) * Math.sin(lon2);
  const z2 = Math.sin(lat2);

  const dot = Math.min(1, Math.max(-1, x1 * x2 + y1 * y2 + z1 * z2));
  const omega = Math.acos(dot);

  if (omega < 1e-5) {
    return [
      [lat1Deg, lon1Deg],
      [lat2Deg, lon2Deg],
    ];
  }

  const sinOmega = Math.sin(omega);
  const steps = Math.max(2, segments);
  const points: Array<[number, number]> = [];

  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    const a = Math.sin((1 - f) * omega) / sinOmega;
    const b = Math.sin(f * omega) / sinOmega;
    const x = a * x1 + b * x2;
    const y = a * y1 + b * y2;
    const z = a * z1 + b * z2;

    const lat = Math.atan2(z, Math.sqrt(x * x + y * y)) * RAD_TO_DEG;
    const lon = Math.atan2(y, x) * RAD_TO_DEG;
    points.push([lat, lon]);
  }

  return points;
}

function projectForwardPoint(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  distanceMeters: number,
): [number, number] {
  const angularDist = distanceMeters / EARTH_RADIUS_M;
  const lat1 = latDeg * DEG_TO_RAD;
  const lon1 = lonDeg * DEG_TO_RAD;
  const brng = headingDeg * DEG_TO_RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAd = Math.sin(angularDist);
  const cosAd = Math.cos(angularDist);

  const lat2 = Math.asin(sinLat1 * cosAd + cosLat1 * sinAd * Math.cos(brng));
  const lon2 =
    lon1 + Math.atan2(Math.sin(brng) * sinAd * cosLat1, cosAd - sinLat1 * Math.sin(lat2));

  let wLon = (((lon2 * RAD_TO_DEG + 180) % 360) + 360) % 360 - 180;
  if (wLon === -180 && lon2 > 0) wLon = 180;
  return [lat2 * RAD_TO_DEG, wLon];
}

export class FlightEnrichmentService {
  private readonly airframeCache = new Map<string, CachedEntry<RawAirframeData>>();
  private readonly routeCache = new Map<string, CachedEntry<RawCallsignRoute>>();
  private readonly airportCache = new Map<string, CachedEntry<FlightAirportInfo | null>>();
  private readonly inFlightAirframe = new Map<string, Promise<RawAirframeData>>();
  private readonly inFlightRoute = new Map<string, Promise<RawCallsignRoute>>();
  private readonly inFlightAirport = new Map<string, Promise<FlightAirportInfo | null>>();
  private readonly fetchImpl: typeof fetch;
  private readonly enabled: boolean;

  constructor(options?: { fetchFn?: typeof fetch; enabled?: boolean }) {
    this.fetchImpl = options?.fetchFn ?? fetch;
    this.enabled = options?.enabled ?? true;
  }

  /**
   * Lightweight summary lookup for airport boards: skips Planespotters photos & SLERP curves.
   */
  async lookupFlightSummary(vehicle: VehicleRecord): Promise<{
    flightInfo: {
      originAirport?: FlightAirportInfo;
      destinationAirport?: FlightAirportInfo;
      airline?: string;
      callsignIata?: string;
      callsignIcao?: string;
      model?: string;
      manufacturer?: string;
      registration?: string;
      owner?: string;
    };
  }> {
    const hex = vehicle.id.startsWith('air:') ? vehicle.id.slice(4).trim().toLowerCase() : '';
    const cleanCallsign = vehicle.callsign.trim().toUpperCase().replace(/\s+/g, '');
    const isLikelyCallsign =
      cleanCallsign.length >= 4 &&
      cleanCallsign !== hex.toUpperCase() &&
      cleanCallsign !== vehicle.meta?.registration?.toUpperCase();

    const [airframe, routeData] = this.enabled
      ? await Promise.all([
          hex ? this.lookupAirframe(hex, true) : Promise.resolve<RawAirframeData>({}),
          isLikelyCallsign
            ? this.lookupCallsignRoute(cleanCallsign)
            : Promise.resolve<RawCallsignRoute>({}),
        ])
      : [{}, {}];

    return {
      flightInfo: {
        originAirport: routeData.origin,
        destinationAirport: routeData.destination,
        airline: routeData.airline,
        callsignIata: routeData.callsignIata,
        callsignIcao: routeData.callsignIcao,
        model: airframe.model,
        manufacturer: airframe.manufacturer,
        registration: airframe.registration,
        owner: airframe.owner,
      },
    };
  }

  async buildEnrichedFlightRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
  ): Promise<VehicleRouteDetails> {
    const hex = vehicle.id.startsWith('air:') ? vehicle.id.slice(4).trim().toLowerCase() : '';
    const cleanCallsign = vehicle.callsign.trim().toUpperCase().replace(/\s+/g, '');
    const isLikelyCallsign =
      cleanCallsign.length >= 4 &&
      cleanCallsign !== hex.toUpperCase() &&
      cleanCallsign !== vehicle.meta?.registration?.toUpperCase();

    const [airframe, routeData] = this.enabled
      ? await Promise.all([
          hex ? this.lookupAirframe(hex) : Promise.resolve<RawAirframeData>({}),
          isLikelyCallsign
            ? this.lookupCallsignRoute(cleanCallsign)
            : Promise.resolve<RawCallsignRoute>({}),
        ])
      : [{}, {}];

    const origin = routeData.origin;
    const destination = routeData.destination;

    let shape: Array<[number, number]> = [];
    let projectedPath: Array<[number, number]> = [];
    let totalDistanceKm: number | undefined;
    let flownDistanceKm: number | undefined;
    let remainingDistanceKm: number | undefined;
    let progressPct: number | undefined;
    let estimatedArrivalMs: number | undefined;

    if (origin && destination) {
      const dOriginM = haversineDistanceMeters(origin.lat, origin.lon, vehicle.lat, vehicle.lon);
      const dDestM = haversineDistanceMeters(
        vehicle.lat,
        vehicle.lon,
        destination.lat,
        destination.lon,
      );
      const totalM = Math.max(1000, dOriginM + dDestM);

      flownDistanceKm = Math.round(dOriginM / 1000);
      remainingDistanceKm = Math.round(dDestM / 1000);
      totalDistanceKm = Math.round(totalM / 1000);
      progressPct = Math.min(99, Math.max(1, Math.round((dOriginM / totalM) * 100)));

      if (vehicle.speed > 25 && dDestM > 1000) {
        estimatedArrivalMs = Date.now() + Math.round((dDestM / vehicle.speed) * 1000);
      }

      // Build seamless flown curve: Origin -> first recorded GPS trail point -> live GPS trail -> aircraft
      if (trail.length >= 2) {
        const firstTrail = trail[0];
        const preTrailArc = interpolateGreatCircle(
          origin.lat,
          origin.lon,
          firstTrail[0],
          firstTrail[1],
          24,
        );
        shape = [...preTrailArc.slice(0, -1), ...trail, [vehicle.lat, vehicle.lon]];
      } else {
        shape = interpolateGreatCircle(origin.lat, origin.lon, vehicle.lat, vehicle.lon, 28);
      }

      projectedPath = interpolateGreatCircle(
        vehicle.lat,
        vehicle.lon,
        destination.lat,
        destination.lon,
        28,
      );
    } else {
      // No scheduled airline route found: show full recorded GPS trail + 85 km forward vector
      if (vehicle.speed > 2) {
        projectedPath = [
          [vehicle.lat, vehicle.lon],
          projectForwardPoint(vehicle.lat, vehicle.lon, vehicle.heading, 42_500),
          projectForwardPoint(vehicle.lat, vehicle.lon, vehicle.heading, 85_000),
        ];
      }
    }

    const modelParts = [airframe.manufacturer, airframe.model].filter(Boolean).join(' ').trim();

    const flightInfo: AircraftFlightInfo = {
      airline: routeData.airline || airframe.owner,
      callsignIata: routeData.callsignIata,
      callsignIcao: routeData.callsignIcao || cleanCallsign,
      aircraftModel: modelParts || vehicle.meta?.aircraftType,
      manufacturer: airframe.manufacturer,
      registration: airframe.registration || vehicle.meta?.registration,
      country: airframe.country || vehicle.meta?.origin,
      owner: airframe.owner,
      photoUrl: airframe.photoUrl,
      photoThumbUrl: airframe.photoThumbUrl,
      photoAuthor: airframe.photoAuthor,
      photoLink: airframe.photoLink,
      photos: airframe.photos,
      originAirport: origin,
      destinationAirport: destination,
      totalDistanceKm,
      flownDistanceKm,
      remainingDistanceKm,
      progressPct,
      estimatedArrivalMs,
    };

    const destLabel =
      origin && destination
        ? `${origin.iata || origin.icao || origin.city || origin.name} → ${destination.iata || destination.icao || destination.city || destination.name}`
        : undefined;

    return {
      vehicleId: vehicle.id,
      routeShortName: routeData.callsignIata || vehicle.callsign,
      routeLongName:
        origin && destination ? `${origin.name} → ${destination.name}` : undefined,
      destination: destLabel,
      previousStops: [],
      upcomingStops: [],
      allStops: [],
      shape,
      trail,
      projectedPath,
      flightInfo,
      source: origin && destination ? 'flight' : 'trail',
    };
  }

  private async lookupAirframe(hex: string, skipPhotos = false): Promise<RawAirframeData> {
    const now = Date.now();
    const cacheKey = skipPhotos ? `${hex}:nophoto` : hex;
    const cached = this.airframeCache.get(hex) ?? this.airframeCache.get(cacheKey);
    if (cached && cached.expiresAt > now) return cached.value;

    const inflight = this.inFlightAirframe.get(cacheKey);
    if (inflight) return inflight;

    const promise = (async (): Promise<RawAirframeData> => {
      const [adsbRes, psRes] = await Promise.allSettled([
        this.fetchJson(`https://api.adsbdb.com/v0/aircraft/${encodeURIComponent(hex)}`),
        skipPhotos
          ? Promise.resolve(null)
          : this.fetchJson(`https://api.planespotters.net/pub/photos/hex/${encodeURIComponent(hex)}`),
      ]);

      const result: RawAirframeData = {};

      if (adsbRes.status === 'fulfilled' && adsbRes.value) {
        const ac = (adsbRes.value as { response?: { aircraft?: Record<string, unknown> } }).response
          ?.aircraft;
        if (ac && typeof ac === 'object') {
          if (typeof ac.manufacturer === 'string') result.manufacturer = ac.manufacturer;
          if (typeof ac.type === 'string') result.model = ac.type;
          else if (typeof ac.icao_type === 'string') result.model = ac.icao_type;
          if (typeof ac.registration === 'string') result.registration = ac.registration;
          if (typeof ac.registered_owner === 'string') result.owner = ac.registered_owner;
          if (typeof ac.registered_owner_country_name === 'string') {
            result.country = ac.registered_owner_country_name;
          }
          if (typeof ac.url_photo === 'string') result.photoUrl = ac.url_photo;
          if (typeof ac.url_photo_thumbnail === 'string') {
            result.photoThumbUrl = ac.url_photo_thumbnail;
          }
        }
      }

      if (!skipPhotos && psRes.status === 'fulfilled' && psRes.value) {
        const photos = (
          psRes.value as {
            photos?: Array<{
              thumbnail?: { src?: string };
              thumbnail_large?: { src?: string };
              photographer?: string;
              link?: string;
            }>;
          }
        ).photos;
        if (Array.isArray(photos)) {
          const collected: NonNullable<RawAirframeData['photos']> = [];
          for (const item of photos) {
            const largeSrc = item.thumbnail_large?.src || item.thumbnail?.src;
            if (!largeSrc) continue;
            if (collected.some((p) => p.url === largeSrc)) continue;
            collected.push({
              url: largeSrc,
              thumbUrl: item.thumbnail?.src || largeSrc,
              author: item.photographer,
              link: item.link,
            });
            if (collected.length >= 5) break;
          }
          if (result.photoUrl && !collected.some((p) => p.url === result.photoUrl)) {
            collected.push({
              url: result.photoUrl,
              thumbUrl: result.photoThumbUrl || result.photoUrl,
            });
          }
          if (collected.length > 0) {
            result.photos = collected;
            if (!result.photoUrl) {
              result.photoUrl = collected[0].url;
              result.photoThumbUrl = collected[0].thumbUrl;
              result.photoAuthor = collected[0].author;
              result.photoLink = collected[0].link;
            }
          }
        }
      }

      setBoundedLru(
        this.airframeCache,
        cacheKey,
        { value: result, expiresAt: Date.now() + CACHE_TTL_MS },
        MAX_CACHE_ENTRIES,
      );
      return result;
    })();

    this.inFlightAirframe.set(cacheKey, promise);
    try {
      return await promise;
    } finally {
      this.inFlightAirframe.delete(cacheKey);
    }
  }

  private async lookupCallsignRoute(callsign: string): Promise<RawCallsignRoute> {
    const now = Date.now();
    const cached = this.routeCache.get(callsign);
    if (cached && cached.expiresAt > now) return cached.value;

    const inflight = this.inFlightRoute.get(callsign);
    if (inflight) return inflight;

    const promise = (async (): Promise<RawCallsignRoute> => {
      const result: RawCallsignRoute = {};

      const adsbJson = await this.fetchJson(
        `https://api.adsbdb.com/v0/callsign/${encodeURIComponent(callsign)}`,
      );
      const fr = (
        adsbJson as {
          response?: {
            flightroute?: {
              callsign_iata?: string;
              callsign_icao?: string;
              airline?: { name?: string };
              origin?: Record<string, unknown>;
              destination?: Record<string, unknown>;
            };
          };
        } | null
      )?.response?.flightroute;

      if (fr && typeof fr === 'object') {
        if (typeof fr.airline?.name === 'string') result.airline = fr.airline.name;
        if (typeof fr.callsign_iata === 'string') result.callsignIata = fr.callsign_iata;
        if (typeof fr.callsign_icao === 'string') result.callsignIcao = fr.callsign_icao;
        const orig = this.parseAdsbAirport(fr.origin);
        const dest = this.parseAdsbAirport(fr.destination);
        if (orig) result.origin = orig;
        if (dest) result.destination = dest;
      }

      // Fallback to HexDB if ADSBDB didn't know this callsign
      if (!result.origin || !result.destination) {
        const hexRoute = (await this.fetchJson(
          `https://hexdb.io/api/v1/route/icao/${encodeURIComponent(callsign)}`,
        )) as { route?: string } | null;

        if (hexRoute && typeof hexRoute.route === 'string' && hexRoute.route.includes('-')) {
          const parts = hexRoute.route
            .split('-')
            .map((s) => s.trim().toUpperCase())
            .filter(Boolean);
          if (parts.length >= 2) {
            const [origCode, destCode] = [parts[0], parts[parts.length - 1]];
            const [origAp, destAp] = await Promise.all([
              this.lookupHexDbAirport(origCode),
              this.lookupHexDbAirport(destCode),
            ]);
            if (origAp) result.origin = origAp;
            if (destAp) result.destination = destAp;
          }
        }
      }

      setBoundedLru(
        this.routeCache,
        callsign,
        { value: result, expiresAt: Date.now() + CACHE_TTL_MS },
        MAX_CACHE_ENTRIES,
      );
      return result;
    })();

    this.inFlightRoute.set(callsign, promise);
    try {
      return await promise;
    } finally {
      this.inFlightRoute.delete(callsign);
    }
  }

  private parseAdsbAirport(raw: Record<string, unknown> | undefined): FlightAirportInfo | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const lat = Number(raw.latitude);
    const lon = Number(raw.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return undefined;
    return {
      iata: typeof raw.iata_code === 'string' && raw.iata_code ? raw.iata_code : undefined,
      icao: typeof raw.icao_code === 'string' && raw.icao_code ? raw.icao_code : undefined,
      name: typeof raw.name === 'string' ? raw.name : 'Aeroporto',
      city: typeof raw.municipality === 'string' ? raw.municipality : undefined,
      country: typeof raw.country_name === 'string' ? raw.country_name : undefined,
      lat,
      lon,
    };
  }

  private async lookupHexDbAirport(icao: string): Promise<FlightAirportInfo | null> {
    const now = Date.now();
    const cached = this.airportCache.get(icao);
    if (cached && cached.expiresAt > now) return cached.value;

    const inflight = this.inFlightAirport.get(icao);
    if (inflight) return inflight;

    const promise = (async (): Promise<FlightAirportInfo | null> => {
      const json = (await this.fetchJson(
        `https://hexdb.io/api/v1/airport/icao/${encodeURIComponent(icao)}`,
      )) as Record<string, unknown> | null;

      let parsed: FlightAirportInfo | null = null;
      if (json && typeof json === 'object') {
        const lat = Number(json.latitude);
        const lon = Number(json.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          parsed = {
            iata: typeof json.iata === 'string' && json.iata ? json.iata : undefined,
            icao: typeof json.icao === 'string' && json.icao ? json.icao : icao,
            name: typeof json.airport === 'string' ? json.airport : icao,
            city: typeof json.region_name === 'string' ? json.region_name : undefined,
            country: typeof json.country_code === 'string' ? json.country_code : undefined,
            lat,
            lon,
          };
        }
      }

      setBoundedLru(
        this.airportCache,
        icao,
        { value: parsed, expiresAt: Date.now() + CACHE_TTL_MS * 4 },
        MAX_CACHE_ENTRIES,
      );
      return parsed;
    })();

    this.inFlightAirport.set(icao, promise);
    try {
      return await promise;
    } finally {
      this.inFlightAirport.delete(icao);
    }
  }

  private async fetchJson(url: string): Promise<unknown | null> {
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }
}
