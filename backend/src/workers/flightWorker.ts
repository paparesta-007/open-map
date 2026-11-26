import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { AircraftSizeCategory, VehicleRecord } from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';

export interface HubPoint {
  lat: number;
  lon: number;
  radiusNm: number;
}

interface AirplanesLiveAircraft {
  hex?: string;
  flight?: string;
  r?: string;
  t?: string;
  category?: string;
  alt_baro?: number | 'ground';
  alt_geom?: number;
  gs?: number;
  track?: number;
  true_heading?: number;
  mag_heading?: number;
  lat?: number;
  lon?: number;
  squawk?: string;
}

interface AdsbV2Response {
  ac?: AirplanesLiveAircraft[];
  aircraft?: AirplanesLiveAircraft[];
}

interface OpenSkyResponse {
  states?: Array<Array<string | number | boolean | null>>;
}

const KNOTS_TO_MS = 0.514444;
const FEET_TO_METERS = 0.3048;

const HELICOPTER_TYPES = new Set([
  'A109', 'A119', 'A139', 'A169', 'A189', 'AS50', 'AS55', 'AS65',
  'B06', 'B212', 'B407', 'B412', 'B429', 'BK17', 'EC20', 'EC30',
  'EC35', 'EC45', 'EC55', 'EC75', 'H125', 'H135', 'H145', 'H160',
  'MD52', 'NH90', 'R22', 'R44', 'R66', 'S76', 'S92', 'UH1',
]);

const EXACT_HEAVIES = new Set(['C17', 'C5', 'C5M']);
const HEAVY_PREFIXES = [
  'A38', 'B74', 'B77', 'A35', 'A34', 'A33', 'B78', 'B76', 'B75',
  'A30', 'A310', 'MD11', 'DC10', 'A400', 'AN12', 'B70', 'IL76',
];
const REGIONAL_PREFIXES = [
  'AT4', 'AT7', 'DH8', 'CRJ', 'E135', 'E145', 'SF34', 'E170', 'E175',
  'C56', 'C68', 'C750', 'GLF', 'GLEX', 'CL3', 'CL6', 'FA', 'LJ', 'PC12', 'PC24',
  'F50', 'F70', 'F100', 'B190', 'SW4', 'D328', 'E55P', 'E50P',
];
const LIGHT_PREFIXES = [
  'C15', 'C17', 'C18', 'C20', 'C21', 'P28', 'PA', 'SR2', 'DA2', 'DA4', 'DA6',
  'DR4', 'M20', 'BE3', 'BE5', 'BE7', 'RV', 'ULAC', 'GLID', 'TBM', 'S22T',
];

export function classifyAircraftSize(
  typeCode?: string,
  category?: string,
  openSkyCat?: number,
): AircraftSizeCategory {
  const t = (typeCode || '').trim().toUpperCase();
  const cat = (category || '').trim().toUpperCase();

  if (cat === 'A7' || openSkyCat === 8 || (t && HELICOPTER_TYPES.has(t))) {
    return 'helicopter';
  }
  if (t) {
    if (EXACT_HEAVIES.has(t) || HEAVY_PREFIXES.some((p) => t.startsWith(p))) return 'heavy';
    if (LIGHT_PREFIXES.some((p) => t.startsWith(p))) return 'light';
    if (REGIONAL_PREFIXES.some((p) => t.startsWith(p))) return 'regional';
  }
  if (cat === 'A5' || openSkyCat === 6) return 'heavy';
  if (cat === 'A1' || openSkyCat === 2) return 'light';
  if (cat === 'A2' || openSkyCat === 3) return 'regional';
  if (openSkyCat === 5) return 'heavy';
  return 'medium';
}

const DEFAULT_HUBS: HubPoint[] = [
  { lat: 45.25, lon: 8.50, radiusNm: 250 },   // Nord Italia (Torino, Milano, Venezia, Alpi)
  { lat: 41.50, lon: 13.20, radiusNm: 250 },  // Centro-Sud Italia (Roma, Napoli, Bari)
  { lat: 50.80, lon: 4.50, radiusNm: 250 },   // Londra, Parigi, Benelux, Francoforte
  { lat: 40.40, lon: -3.70, radiusNm: 250 },  // Spagna / Mediterraneo Ovest
  { lat: 59.50, lon: 20.00, radiusNm: 250 },  // Nord Europa / Helsinki / Stoccolma
  { lat: 40.70, lon: -74.00, radiusNm: 250 }, // New York / Boston / US East
  { lat: 34.00, lon: -118.20, radiusNm: 250 },// Los Angeles / US West
  { lat: 25.25, lon: 55.35, radiusNm: 250 },  // Dubai / Golfo
  { lat: 35.68, lon: 139.76, radiusNm: 250 }, // Tokyo / Giappone
];

function parseHubs(raw?: string): HubPoint[] {
  if (!raw?.trim()) return DEFAULT_HUBS;
  const parsed = raw
    .split(';')
    .map((chunk) => chunk.trim())
    .filter(Boolean)
    .map((chunk) => {
      const [latStr, lonStr, radStr] = chunk.split(',');
      return {
        lat: Number(latStr),
        lon: Number(lonStr),
        radiusNm: Math.min(250, Math.max(25, Number(radStr) || 250)),
      };
    })
    .filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));

  return parsed.length > 0 ? parsed : DEFAULT_HUBS;
}

export class FlightWorker {
  private readonly store: InMemorySpatialStore;
  private readonly provider: string;
  private readonly intervalMs: number;
  private readonly hubs: HubPoint[];
  private readonly getFocusPoints?: () => HubPoint[];
  private readonly shouldPoll?: () => boolean;
  private readonly recentFetches = new Map<string, number>();
  private timer?: NodeJS.Timeout;
  private hubCursor = 0;
  private isPolling = false;
  private lastImmediateAt = 0;

  constructor(
    store: InMemorySpatialStore,
    options?: {
      provider?: string;
      intervalMs?: number;
      hubsRaw?: string;
      getFocusPoints?: () => HubPoint[];
      shouldPoll?: () => boolean;
    },
  ) {
    this.store = store;
    this.provider = (options?.provider || process.env.FLIGHT_PROVIDER || 'adsb_fi').toLowerCase();
    this.intervalMs = Math.max(1800, options?.intervalMs ?? Number(process.env.FLIGHT_POLL_INTERVAL_MS || 2200));
    this.hubs = parseHubs(options?.hubsRaw ?? process.env.FLIGHT_GLOBAL_HUBS);
    this.getFocusPoints = options?.getFocusPoints;
    this.shouldPoll = options?.shouldPoll;
  }

  start(): void {
    if (this.timer) return;
    console.log(
      `[FlightWorker] Avviato (provider=${this.provider}, interval=${this.intervalMs}ms, hubs=${this.hubs.length})`,
    );
    if (!this.shouldPoll || this.shouldPoll()) {
      // Warm up Italian & European hubs immediately on boot only if aircraft are enabled
      void this.warmupInitialHubs();
    }
    this.timer = setInterval(() => {
      void this.pollTick();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  /**
   * Immediately fetches ADS-B aircraft around a newly focused camera region
   * so zooming into any city shows planes right away.
   */
  triggerViewportFetch(lat: number, lon: number): void {
    if (this.provider === 'opensky') return;
    const now = Date.now();
    if (now - this.lastImmediateAt < 1200) return;

    const bucketKey = `${Math.round(lat / 3)}:${Math.round(lon / 3)}`;
    const lastFetched = this.recentFetches.get(bucketKey) ?? 0;
    if (now - lastFetched < 6000) return;

    this.lastImmediateAt = now;
    this.recordRecentFetch(bucketKey, now);
    void this.fetchAdsbPoint({ lat, lon, radiusNm: 250 }, 'adsb_lol').catch(() => {});
  }

  private recordRecentFetch(key: string, now: number): void {
    if (this.recentFetches.size > 200) {
      for (const [k, ts] of this.recentFetches) {
        if (now - ts > 60_000) this.recentFetches.delete(k);
      }
      if (this.recentFetches.size > 200) {
        const oldest = this.recentFetches.keys().next().value;
        if (oldest !== undefined) this.recentFetches.delete(oldest);
      }
    }
    this.recentFetches.set(key, now);
  }

  private async warmupInitialHubs(): Promise<void> {
    if (this.provider === 'opensky') {
      await this.pollOpenSky().catch(() => {});
      return;
    }
    const northItaly = this.hubs[0];
    const southItaly = this.hubs[1] ?? this.hubs[0];
    await Promise.allSettled([
      this.fetchAdsbPoint(northItaly, 'adsb_fi'),
      this.fetchAdsbPoint(southItaly, 'adsb_lol'),
    ]);
  }

  private async pollTick(): Promise<void> {
    if (this.isPolling) return;
    if (this.shouldPoll && !this.shouldPoll()) return;
    this.isPolling = true;

    try {
      if (this.provider === 'opensky') {
        await this.pollOpenSky();
      } else {
        const hubA = this.hubs[this.hubCursor % this.hubs.length];
        this.hubCursor++;

        const focusPoints = this.getFocusPoints?.() ?? [];
        const hubB =
          focusPoints.length > 0
            ? focusPoints[this.hubCursor % focusPoints.length]
            : this.hubs[this.hubCursor % this.hubs.length];
        if (focusPoints.length === 0) this.hubCursor++;

        // Query primary and secondary public ADS-B networks concurrently (1 req / 2.2s per host)
        await Promise.allSettled([
          this.fetchAdsbPoint(hubA, 'adsb_fi'),
          this.fetchAdsbPoint(hubB, 'adsb_lol'),
        ]);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[FlightWorker] Errore polling: ${msg}`);
    } finally {
      this.isPolling = false;
    }
  }

  private async fetchAdsbPoint(point: HubPoint, preferredHost: string): Promise<void> {
    const lat = point.lat.toFixed(3);
    const lon = point.lon.toFixed(3);
    const dist = Math.round(point.radiusNm);

    const buildUrl = (host: string) => {
      if (host === 'adsb_lol') return `https://api.adsb.lol/v2/point/${lat}/${lon}/${dist}`;
      if (host === 'airplanes_live') return `https://api.airplanes.live/v2/point/${lat}/${lon}/${dist}`;
      return `https://opendata.adsb.fi/api/v2/lat/${lat}/lon/${lon}/dist/${dist}`;
    };

    let activeHost = preferredHost;
    let res = await fetch(buildUrl(activeHost), {
      headers: { Accept: 'application/json', 'User-Agent': 'GlobalTransit3D/1.0' },
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      activeHost = activeHost === 'adsb_fi' ? 'adsb_lol' : 'adsb_fi';
      res = await fetch(buildUrl(activeHost), {
        headers: { Accept: 'application/json', 'User-Agent': 'GlobalTransit3D/1.0' },
        signal: AbortSignal.timeout(8000),
      });
    }

    if (!res.ok) return;

    const data = (await res.json()) as AdsbV2Response;
    const list = data.ac ?? data.aircraft ?? [];
    const now = Date.now();
    const bucketKey = `${Math.round(point.lat / 3)}:${Math.round(point.lon / 3)}`;
    this.recordRecentFetch(bucketKey, now);

    const batch: VehicleRecord[] = [];

    for (const ac of list) {
      if (typeof ac.lat !== 'number' || typeof ac.lon !== 'number' || !ac.hex) continue;

      const id = `air:${ac.hex.toLowerCase()}`;
      const prev = this.store.get(id);

      let altitude = 0;
      if (typeof ac.alt_baro === 'number') {
        altitude = Math.max(0, ac.alt_baro * FEET_TO_METERS);
      } else if (typeof ac.alt_geom === 'number') {
        altitude = Math.max(0, ac.alt_geom * FEET_TO_METERS);
      } else if (ac.alt_baro !== 'ground' && prev) {
        altitude = prev.altitude;
      }

      let speed = typeof ac.gs === 'number' ? Math.max(0, ac.gs * KNOTS_TO_MS) : prev?.speed ?? 0;
      let heading =
        typeof ac.track === 'number'
          ? ac.track
          : typeof ac.true_heading === 'number'
            ? ac.true_heading
            : typeof ac.mag_heading === 'number'
              ? ac.mag_heading
              : prev?.heading ?? 0;

      if (prev && (!ac.track || speed === 0)) {
        const dtSec = (now - prev.updatedAt) / 1000;
        const distM = haversineDistanceMeters(prev.lat, prev.lon, ac.lat, ac.lon);
        if (dtSec >= 1 && dtSec <= 45 && distM > 20) {
          if (speed === 0) speed = Math.min(340, distM / dtSec);
          if (typeof ac.track !== 'number') {
            heading = computeBearingDegrees(prev.lat, prev.lon, ac.lat, ac.lon);
          }
        }
      }

      const typeCode = ac.t?.trim().toUpperCase();
      const aircraftSize = classifyAircraftSize(typeCode, ac.category);
      const isHelicopter = aircraftSize === 'helicopter';

      const callsign = ac.flight?.trim() || ac.r?.trim() || ac.hex.toUpperCase();

      batch.push({
        id,
        type: 'aircraft',
        callsign,
        lat: ac.lat,
        lon: ac.lon,
        altitude,
        speed,
        heading,
        updatedAt: now,
        meta: {
          operator: isHelicopter ? 'Elicottero ADS-B' : 'Volo ADS-B',
          squawk: ac.squawk,
          registration: ac.r,
          aircraftType: typeCode,
          aircraftSize,
          isHelicopter,
          source: activeHost,
        },
      });
    }

    if (batch.length > 0) {
      this.store.upsertBatch(batch);
    }
  }

  private async pollOpenSky(): Promise<void> {
    const url = 'https://opensky-network.org/api/states/all';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'GlobalTransit3D/1.0',
    };

    const user = process.env.OPENSKY_USERNAME?.trim();
    const pass = process.env.OPENSKY_PASSWORD?.trim();
    if (user && pass) {
      headers.Authorization = `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`;
    }

    const res = await fetch(url, { headers, signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(`HTTP ${res.status} da OpenSky`);

    const data = (await res.json()) as OpenSkyResponse;
    if (!Array.isArray(data.states)) return;

    const now = Date.now();
    const batch: VehicleRecord[] = [];

    for (const s of data.states) {
      const icao24 = typeof s[0] === 'string' ? s[0].trim() : '';
      const callsignRaw = typeof s[1] === 'string' ? s[1].trim() : '';
      const originCountry = typeof s[2] === 'string' ? s[2] : undefined;
      const lon = typeof s[5] === 'number' ? s[5] : null;
      const lat = typeof s[6] === 'number' ? s[6] : null;
      const baroAlt = typeof s[7] === 'number' ? s[7] : 0;
      const onGround = Boolean(s[8]);
      const velocity = typeof s[9] === 'number' ? s[9] : 0;
      const trueTrack = typeof s[10] === 'number' ? s[10] : 0;
      const geoAlt = typeof s[13] === 'number' ? s[13] : baroAlt;
      const openSkyCat = typeof s[17] === 'number' ? s[17] : undefined;
      const aircraftSize = classifyAircraftSize(undefined, undefined, openSkyCat);

      if (!icao24 || lat === null || lon === null) continue;

      batch.push({
        id: `air:${icao24.toLowerCase()}`,
        type: 'aircraft',
        callsign: callsignRaw || icao24.toUpperCase(),
        lat,
        lon,
        altitude: onGround ? 0 : Math.max(0, geoAlt || baroAlt || 0),
        speed: Math.max(0, velocity),
        heading: trueTrack,
        updatedAt: now,
        meta: {
          operator: aircraftSize === 'helicopter' ? 'Elicottero OpenSky' : 'Volo OpenSky',
          origin: originCountry,
          aircraftSize,
          isHelicopter: aircraftSize === 'helicopter',
          source: 'opensky',
        },
      });
    }

    if (batch.length > 0) {
      this.store.upsertBatch(batch);
    }
  }
}
