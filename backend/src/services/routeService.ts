import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import type { TransitFeedConfig } from '../config/transitFeeds.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  BoundingBox,
  MapStopPin,
  RouteStopInfo,
  SiblingStopInfo,
  StopArrivalInfo,
  StopArrivalsResponse,
  StopLineBranchStop,
  StopLineShape,
  VehicleRecord,
  VehicleRouteDetails,
  VehicleType,
} from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';
import {
  buildCompactGtfsIndex,
  parseCsvLine,
  type CompactGtfsIndex,
} from '../utils/gtfsParser.js';
import {
  fetchSelectiveZipEntries,
  streamZipEntryLines,
} from '../utils/zipSelectiveExtractor.js';
import { FlightEnrichmentService } from './flightEnrichmentService.js';
import { RouteGeometryService } from './routeGeometryService.js';

interface CachedTripUpdateEntry {
  tripId?: string;
  routeId?: string;
  isCancelled?: boolean;
  stopUpdates: Array<{
    stopId: string;
    sequence?: number;
    arrivalTimeMs?: number;
    delaySec?: number;
  }>;
  delaySec?: number;
}

interface CachedTripUpdatesFeed {
  byTripId: Map<string, CachedTripUpdateEntry>;
  byVehicleId: Map<string, CachedTripUpdateEntry>;
  /** Inverted index: stopId -> list of matching trip entries for O(1) stop board lookup */
  byStopId: Map<string, Array<{ entry: CachedTripUpdateEntry; stopIdx: number }>>;
  fetchedAt: number;
}

const STATIC_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const TRIP_UPDATES_TTL_MS = 20_000;       // 20 seconds
const RESOLVED_TTL_MS = 15_000;           // 15 seconds

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/** Geographic bounding boxes for proactive GTFS stop discovery even before vehicles are clicked */
const CITY_FEED_COVERAGE: Array<{ feedId: string; bbox: BoundingBox }> = [
  { feedId: 'torino-gtt', bbox: { minLat: 44.85, maxLat: 45.28, minLon: 7.42, maxLon: 7.95 } },
  { feedId: 'roma-atac', bbox: { minLat: 41.65, maxLat: 42.12, minLon: 12.2, maxLon: 12.78 } },
  { feedId: 'milano-atm', bbox: { minLat: 45.38, maxLat: 45.58, minLon: 9.04, maxLon: 9.31 } },
  { feedId: 'milano-autoguidovie', bbox: { minLat: 45.25, maxLat: 45.68, minLon: 8.95, maxLon: 9.55 } },
  { feedId: 'napoli-anm', bbox: { minLat: 40.75, maxLat: 40.98, minLon: 14.12, maxLon: 14.42 } },
  { feedId: 'bologna-tper', bbox: { minLat: 44.38, maxLat: 44.62, minLon: 11.18, maxLon: 11.52 } },
  { feedId: 'firenze-toscana', bbox: { minLat: 43.68, maxLat: 43.88, minLon: 11.1, maxLon: 11.38 } },
  { feedId: 'venezia-actv-terra', bbox: { minLat: 45.38, maxLat: 45.55, minLon: 12.18, maxLon: 12.45 } },
  { feedId: 'venezia-vaporetti', bbox: { minLat: 45.38, maxLat: 45.52, minLon: 12.22, maxLon: 12.48 } },
  { feedId: 'bari-amtab', bbox: { minLat: 41.04, maxLat: 41.18, minLon: 16.75, maxLon: 17.0 } },
  { feedId: 'italia-trenitalia', bbox: { minLat: 36.5, maxLat: 47.2, minLon: 6.5, maxLon: 18.6 } },
  { feedId: 'helsinki-hsl', bbox: { minLat: 60.05, maxLat: 60.4, minLon: 24.55, maxLon: 25.25 } },
  { feedId: 'boston-mbta', bbox: { minLat: 42.18, maxLat: 42.55, minLon: -71.3, maxLon: -70.85 } },
];

function bboxesOverlap(a: BoundingBox, b: BoundingBox): boolean {
  return a.minLat <= b.maxLat && a.maxLat >= b.minLat && a.minLon <= b.maxLon && a.maxLon >= b.minLon;
}

function normalizeStopName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function bearingToItalianLabel(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  const dirs = [
    '↑ Dir. Nord',
    '↗ Dir. Nord-Est',
    '→ Dir. Est',
    '↘ Dir. Sud-Est',
    '↓ Dir. Sud',
    '↙ Dir. Sud-Ovest',
    '← Dir. Ovest',
    '↖ Dir. Nord-Ovest',
  ];
  return dirs[Math.round(norm / 45) % 8];
}

function projectPoint(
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

function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function decodeLong(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (
    val &&
    typeof val === 'object' &&
    'toNumber' in val &&
    typeof (val as { toNumber: () => number }).toNumber === 'function'
  ) {
    return (val as { toNumber: () => number }).toNumber();
  }
  if (typeof val === 'string' && val.length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export type LiveRouteProvider = (
  vehicle: VehicleRecord,
  trail: Array<[number, number]>,
) => VehicleRouteDetails | null | Promise<VehicleRouteDetails | null>;

export type ScheduledStopProvider = (
  stopId: string,
  feedId: string,
  nowMs: number,
) => StopArrivalInfo[];

interface StaticStopTimeEntry {
  stopId: string;
  sequence: number;
  arrivalSec?: number;
}

function parseGtfsClockToEpochMs(rawTime: string): number | undefined {
  const m = rawTime.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return undefined;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime() + (h * 3600 + min * 60 + s) * 1000;
}

export class RouteService {
  private readonly store: InMemorySpatialStore;
  private readonly feedsById = new Map<string, TransitFeedConfig>();
  private readonly liveProviders = new Map<string, LiveRouteProvider>();
  private readonly scheduledStopProviders = new Map<string, ScheduledStopProvider>();

  private readonly staticCache = new Map<string, CompactGtfsIndex>();
  private readonly tripUpdatesCache = new Map<string, CachedTripUpdatesFeed>();
  private readonly tripStopTimesCache = new Map<string, StaticStopTimeEntry[]>();
  private readonly resolvedCache = new Map<
    string,
    { data: VehicleRouteDetails; expiresAt: number }
  >();

  private readonly inFlightStatic = new Map<string, Promise<CompactGtfsIndex | null>>();
  private readonly inFlightTripUpdates = new Map<string, Promise<CachedTripUpdatesFeed | null>>();
  private readonly inFlightStopTimes = new Map<string, Promise<StaticStopTimeEntry[]>>();

  private readonly maxStaticFeeds: number;
  private readonly flightEnrichment: FlightEnrichmentService;
  private readonly routeGeometry: RouteGeometryService;

  constructor(
    store: InMemorySpatialStore,
    feeds: TransitFeedConfig[],
    options?: {
      maxStaticFeeds?: number;
      flightEnrichment?: FlightEnrichmentService;
      routeGeometry?: RouteGeometryService;
    },
  ) {
    this.store = store;
    this.maxStaticFeeds = options?.maxStaticFeeds ?? 8;
    this.flightEnrichment = options?.flightEnrichment ?? new FlightEnrichmentService();
    this.routeGeometry = options?.routeGeometry ?? new RouteGeometryService();
    this.registerFeeds(feeds);
  }

  registerFeeds(feeds: TransitFeedConfig[]): void {
    for (const f of feeds) {
      this.feedsById.set(f.id, f);
    }
  }

  registerLiveRouteProvider(sourceId: string, provider: LiveRouteProvider): void {
    this.liveProviders.set(sourceId, provider);
  }

  registerScheduledStopProvider(sourceId: string, provider: ScheduledStopProvider): void {
    this.scheduledStopProviders.set(sourceId, provider);
  }

  /** Allows tests to pre-seed a static GTFS index without network calls */
  seedStaticIndex(feedId: string, index: CompactGtfsIndex): void {
    setBoundedLru(this.staticCache, feedId, index, this.maxStaticFeeds);
  }

  getCacheSizes(): { staticFeeds: number; tripUpdates: number; resolved: number } {
    return {
      staticFeeds: this.staticCache.size,
      tripUpdates: this.tripUpdatesCache.size,
      resolved: this.resolvedCache.size,
    };
  }

  async getVehicleRoute(vehicleId: string): Promise<VehicleRouteDetails | null> {
    const vehicle = this.store.get(vehicleId);
    if (!vehicle) return null;

    const now = Date.now();
    const cached = this.resolvedCache.get(vehicleId);
    if (cached && cached.expiresAt > now) {
      return {
        ...cached.data,
        trail: this.store.getTrail(vehicleId),
      };
    }

    const trail = this.store.getTrail(vehicleId);

    if (vehicle.type === 'aircraft') {
      const enriched = await this.flightEnrichment.buildEnrichedFlightRoute(vehicle, trail);
      setBoundedLru(
        this.resolvedCache,
        vehicleId,
        { data: enriched, expiresAt: now + RESOLVED_TTL_MS },
        150,
      );
      return enriched;
    }

    const feedId = vehicle.meta?.source || vehicleId.split(':')[0];
    const customProvider = this.liveProviders.get(feedId);
    if (customProvider) {
      const provided = await customProvider(vehicle, trail);
      if (provided) {
        this.backfillStopTimes(provided.allStops ?? []);
        this.backfillStopTimes(provided.previousStops ?? []);
        this.backfillStopTimes(provided.upcomingStops ?? []);
        if (provided.nextStop) this.backfillStopTimes([provided.nextStop]);
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: provided, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
        return provided;
      }
    }

    const feedCfg = this.feedsById.get(feedId);

    if (!feedCfg?.staticGtfsUrl) {
      return this.buildTrailRoute(vehicle, trail);
    }

    const [staticIdx, tripUpdates] = await Promise.all([
      this.loadStaticIndex(feedCfg),
      this.loadTripUpdates(feedCfg),
    ]);

    if (!staticIdx) {
      return this.buildTrailRoute(vehicle, trail);
    }

    const resolved = await this.resolveGtfsRoute(
      vehicle,
      trail,
      staticIdx,
      tripUpdates,
      feedId,
      feedCfg,
    );
    setBoundedLru(
      this.resolvedCache,
      vehicleId,
      { data: resolved, expiresAt: now + RESOLVED_TTL_MS },
      150,
    );
    return resolved;
  }

  private discoverFeedsForBBox(bbox: BoundingBox): string[] {
    const feedIds = new Set<string>();

    // Check pre-seeded static caches first
    for (const feedId of this.staticCache.keys()) {
      if (this.feedsById.has(feedId)) feedIds.add(feedId);
    }

    // Check known city coverages
    for (const cov of CITY_FEED_COVERAGE) {
      if (bboxesOverlap(bbox, cov.bbox) && this.feedsById.has(cov.feedId)) {
        feedIds.add(cov.feedId);
      }
    }

    // Check live vehicles near bbox
    const padBBox: BoundingBox = {
      minLat: bbox.minLat - 0.08,
      maxLat: bbox.maxLat + 0.08,
      minLon: bbox.minLon - 0.1,
      maxLon: bbox.maxLon + 0.1,
    };
    const nearby = this.store.queryBBox(padBBox, ['bus', 'tram', 'metro', 'train', 'ship'], 400);
    for (const v of nearby) {
      const src = v.meta?.source || v.id.split(':')[0];
      if (this.feedsById.has(src)) feedIds.add(src);
    }

    return Array.from(feedIds);
  }

  private backfillStopTimes(stops: RouteStopInfo[], fallbackDelaySec?: number): void {
    for (const s of stops) {
      const delay = s.delaySec ?? fallbackDelaySec;
      const offsetMs = typeof delay === 'number' && Number.isFinite(delay) ? delay * 1000 : 0;
      const baseMs = s.realTimeMs ?? s.scheduledTimeMs ?? s.arrivalTimeMs;
      if (baseMs === undefined) continue;
      if (s.scheduledTimeMs === undefined) {
        s.scheduledTimeMs = s.realTimeMs !== undefined ? s.realTimeMs - offsetMs : baseMs;
      }
      if (s.realTimeMs === undefined) {
        s.realTimeMs = s.scheduledTimeMs + offsetMs;
      }
      if (s.arrivalTimeMs === undefined) {
        s.arrivalTimeMs = s.realTimeMs ?? s.scheduledTimeMs;
      }
    }
  }

  /**
   * Returns interactive transit stop pins inside a camera bounding box.
   * For regional zooms (or when onlyTrainStations=true), exposes rail stations cleanly.
   */
  async getStopsInBounds(
    bbox: BoundingBox,
    maxStops = 200,
    options?: { onlyTrainStations?: boolean },
  ): Promise<MapStopPin[]> {
    const latSpan = Math.abs(bbox.maxLat - bbox.minLat);
    const lonSpan = Math.abs(bbox.maxLon - bbox.minLon);
    const regionalRailMode = Boolean(options?.onlyTrainStations) || latSpan > 0.35 || lonSpan > 0.45;

    // Avoid returning tens of thousands of pins when zoomed far out at continental scale
    if (latSpan > 1.35 || lonSpan > 1.85) return [];

    let feedIds = this.discoverFeedsForBBox(bbox);
    if (regionalRailMode) {
      feedIds = feedIds.filter((fid) => this.feedsById.get(fid)?.defaultType === 'train');
    }
    if (feedIds.length === 0) return [];

    const rawStops: MapStopPin[] = [];

    await Promise.all(
      feedIds.map(async (feedId) => {
        const cfg = this.feedsById.get(feedId);
        if (!cfg) return;
        const idx = await this.loadStaticIndex(cfg);
        if (!idx) return;

        for (const [stopId, meta] of idx.stops) {
          if (
            meta.lat >= bbox.minLat &&
            meta.lat <= bbox.maxLat &&
            meta.lon >= bbox.minLon &&
            meta.lon <= bbox.maxLon
          ) {
            rawStops.push({
              stopId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              vehicleType: cfg.defaultType,
              lat: meta.lat,
              lon: meta.lon,
            });
          }
        }
      }),
    );

    if (rawStops.length === 0) return [];

    // Sort by proximity to viewport center, reserving priority slots for rail/metro stations
    // so dense bus stop grids never evict major train or metro stations at city zoom.
    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;
    const byCenterDist = (a: MapStopPin, b: MapStopPin) => {
      const da = (a.lat - centerLat) ** 2 + (a.lon - centerLon) ** 2;
      const db = (b.lat - centerLat) ** 2 + (b.lon - centerLon) ** 2;
      return da - db;
    };

    const railAndMetro: MapStopPin[] = [];
    const surfaceStops: MapStopPin[] = [];
    for (const s of rawStops) {
      if (s.vehicleType === 'train' || s.vehicleType === 'metro') {
        railAndMetro.push(s);
      } else {
        surfaceStops.push(s);
      }
    }
    railAndMetro.sort(byCenterDist);
    surfaceStops.sort(byCenterDist);

    const priorityRail = railAndMetro.slice(0, Math.min(80, Math.max(25, Math.floor(maxStops * 0.45))));
    const remainingSlots = Math.max(0, maxStops - priorityRail.length);
    const selected = [...priorityRail, ...surfaceStops.slice(0, remainingSlots)];

    // Annotate twin / opposite-side stops within 65 meters
    for (let i = 0; i < selected.length; i++) {
      let twins = 0;
      for (let j = 0; j < selected.length; j++) {
        if (i === j) continue;
        const d = haversineDistanceMeters(
          selected[i].lat,
          selected[i].lon,
          selected[j].lat,
          selected[j].lon,
        );
        if (d <= 65) twins++;
      }
      if (twins > 0) selected[i].twinCount = twins + 1;
    }

    return selected;
  }

  /**
   * Finds the best matching GTFS stop within radiusMeters of a clicked map coordinate.
   * Supports optional base-map POI hints (`name` and `preferType`) so clicking a railway station
   * icon reliably binds to the rail station even if bus stops sit closer to the POI marker.
   */
  async findNearbyStop(
    lat: number,
    lon: number,
    radiusMeters = 55,
    options?: { name?: string; preferType?: VehicleType },
  ): Promise<MapStopPin | null> {
    const delta = Math.max(0.0025, (radiusMeters * 1.35) / 111_000);
    const stops = await this.getStopsInBounds(
      {
        minLat: lat - delta,
        maxLat: lat + delta,
        minLon: lon - delta,
        maxLon: lon + delta,
      },
      360,
    );

    const rawHint = options?.name ? normalizeStopName(options.name) : '';
    const hintTokens = rawHint
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !['stazione', 'station', 'fermata', 'fs', 'di', 'metro'].includes(t));

    let best: MapStopPin | null = null;
    let bestScore = Infinity;

    for (const s of stops) {
      const d = haversineDistanceMeters(lat, lon, s.lat, s.lon);
      if (d > radiusMeters) continue;

      let score = d;
      if (options?.preferType) {
        if (s.vehicleType === options.preferType) {
          score -= 420;
        } else if (options.preferType === 'train') {
          score += 260;
        }
      }

      if (hintTokens.length > 0) {
        const stopNorm = normalizeStopName(s.stopName);
        if (stopNorm === rawHint) {
          score -= 520;
        } else {
          let hits = 0;
          for (const tok of hintTokens) {
            if (stopNorm.includes(tok)) hits++;
          }
          if (hits > 0) {
            score -= Math.round(380 * (hits / hintTokens.length));
          }
        }
      }

      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }

    return best;
  }

  /**
   * Searches stops using multi-token fuzzy matching across stop names, codes, cities, and operators.
   * Automatically loads matching city feeds if the user includes a city keyword (e.g. "torino xvii").
   */
  async searchStops(
    query: string,
    lat?: number,
    lon?: number,
    limit = 10,
  ): Promise<MapStopPin[]> {
    const normQ = normalizeStopName(query);
    const rawLower = query.trim().toLowerCase();
    if (normQ.length < 2) return [];

    const tokens = normQ.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];

    // Lazy-load any city feeds explicitly mentioned in the query (even when viewport is elsewhere)
    const feedsToEnsure = new Set<string>();
    for (const [fid, cfg] of this.feedsById) {
      const cityNorm = normalizeStopName(cfg.city);
      const opNorm = normalizeStopName(cfg.operator);
      const feedNorm = normalizeStopName(fid);
      for (const tok of tokens) {
        if (tok.length >= 3 && (cityNorm.includes(tok) || opNorm.includes(tok) || feedNorm.includes(tok))) {
          feedsToEnsure.add(fid);
        }
      }
    }

    if (lat !== undefined && lon !== undefined) {
      for (const fid of this.discoverFeedsForBBox({
        minLat: lat - 0.15,
        maxLat: lat + 0.15,
        minLon: lon - 0.2,
        maxLon: lon + 0.2,
      }).slice(0, 3)) {
        feedsToEnsure.add(fid);
      }
    }

    if (feedsToEnsure.size > 0) {
      await Promise.all(
        Array.from(feedsToEnsure)
          .slice(0, 5)
          .map((fid) => {
            const cfg = this.feedsById.get(fid);
            return cfg && !this.staticCache.has(fid) ? this.loadStaticIndex(cfg) : Promise.resolve(null);
          }),
      );
    }

    const matches: Array<{ pin: MapStopPin; score: number }> = [];

    for (const [feedId, idx] of this.staticCache) {
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;

      const feedContext = `${normalizeStopName(cfg.city)} ${normalizeStopName(cfg.operator)} ${normalizeStopName(feedId)}`;
      const feedMatchedTokens = tokens.filter((t) => feedContext.includes(t));
      const hasExplicitCityMatch = feedMatchedTokens.length > 0;

      for (const [stopId, meta] of idx.stops) {
        const nameNorm = normalizeStopName(meta.name);
        const codeLower = meta.code?.toLowerCase() || '';
        const idLower = stopId.toLowerCase();
        const descNorm = meta.desc ? normalizeStopName(meta.desc) : '';

        // Exact code/ID shortcut
        if (codeLower === rawLower || idLower === rawLower) {
          matches.push({
            pin: {
              stopId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              vehicleType: cfg.defaultType,
              lat: meta.lat,
              lon: meta.lon,
            },
            score: 140,
          });
          continue;
        }

        const stopWords = nameNorm.split(/\s+/).filter(Boolean);
        const combinedHaystack = `${nameNorm} ${codeLower} ${descNorm} ${feedContext}`;

        let allTokensMatch = true;
        let score = 0;
        let matchedInStopText = 0;

        for (const tok of tokens) {
          const wordExact = stopWords.some((w) => w === tok);
          const wordPrefix = stopWords.some((w) => w.startsWith(tok));
          const inName = nameNorm.includes(tok);
          const inCodeOrDesc = codeLower.includes(tok) || descNorm.includes(tok);

          if (wordExact) {
            score += 42;
            matchedInStopText++;
          } else if (wordPrefix) {
            score += 30;
            matchedInStopText++;
          } else if (inName) {
            score += 18;
            matchedInStopText++;
          } else if (inCodeOrDesc) {
            score += 14;
            matchedInStopText++;
          } else if (feedContext.includes(tok)) {
            score += 16;
          } else if (!combinedHaystack.includes(tok)) {
            allTokensMatch = false;
            break;
          }
        }

        if (!allTokensMatch || matchedInStopText === 0) continue;

        if (nameNorm === normQ) score += 45;
        else if (nameNorm.startsWith(normQ)) score += 25;
        else if (nameNorm.includes(normQ)) score += 12;

        if (meta.desc && /metro|stazione|fs|rail/i.test(`${meta.name} ${meta.desc}`)) {
          score += 6;
        }

        if (lat !== undefined && lon !== undefined && !hasExplicitCityMatch) {
          const distKm = haversineDistanceMeters(lat, lon, meta.lat, meta.lon) / 1000;
          score -= Math.min(25, distKm * 0.4);
        }

        matches.push({
          pin: {
            stopId,
            stopCode: meta.code,
            stopName: meta.name,
            desc: meta.desc,
            feedId,
            vehicleType: cfg.defaultType,
            lat: meta.lat,
            lon: meta.lon,
          },
          score,
        });
      }
    }

    matches.sort((a, b) => b.score - a.score);

    // Deduplicate identical (name + feedId) pairs within 80m in search dropdown, showing twin count
    const deduped: MapStopPin[] = [];
    for (const { pin } of matches) {
      const existing = deduped.find(
        (p) =>
          p.feedId === pin.feedId &&
          normalizeStopName(p.stopName) === normalizeStopName(pin.stopName) &&
          haversineDistanceMeters(p.lat, p.lon, pin.lat, pin.lon) < 90,
      );
      if (existing) {
        existing.twinCount = (existing.twinCount ?? 1) + 1;
        continue;
      }
      deduped.push(pin);
      if (deduped.length >= limit) break;
    }

    return deduped;
  }

  /**
   * Returns the static GTFS polyline shape for a given transit line (e.g. when filtering by line chip at a stop).
   */
  async getLineShape(feedId: string, line: string): Promise<Array<[number, number]>> {
    const cfg = this.feedsById.get(feedId);
    if (!cfg) return [];
    const idx = await this.loadStaticIndex(cfg);
    if (!idx) return [];

    const target = line.trim().toUpperCase();
    const strippedTarget = target.endsWith('U') && target.length > 1 ? target.slice(0, -1) : target;
    let matchedRouteId: string | undefined;

    for (const [rId, rMeta] of idx.routes) {
      const sn = rMeta.shortName.trim().toUpperCase();
      const ri = rId.trim().toUpperCase();
      if (sn === target || ri === target || sn === strippedTarget || ri === strippedTarget) {
        matchedRouteId = rId;
        break;
      }
    }

    const trip =
      (matchedRouteId
        ? idx.routeFallbackTrips.get(`${matchedRouteId}:0`) ||
          idx.routeFallbackTrips.get(`${matchedRouteId}:1`) ||
          idx.routeFallbackTrips.get(matchedRouteId)
        : undefined) ||
      idx.routeFallbackTrips.get(`sn:${target}:0`) ||
      idx.routeFallbackTrips.get(`sn:${target}:1`) ||
      idx.routeFallbackTrips.get(`sn:${target}`) ||
      idx.routeFallbackTrips.get(`sn:${strippedTarget}:0`) ||
      idx.routeFallbackTrips.get(`sn:${strippedTarget}`);

    if (trip?.shapeId) {
      const flat = idx.shapes.get(trip.shapeId);
      if (flat) {
        const shape: Array<[number, number]> = [];
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
        return shape;
      }
    }

    // Fallback: if static feed omits shapes.txt (e.g. Trenitalia), snap stops from a live trip update
    const tuFeed = await this.loadTripUpdates(cfg);
    if (tuFeed) {
      for (const entry of tuFeed.byTripId.values()) {
        const entryRoute = entry.routeId?.trim().toUpperCase();
        const matchesLine =
          (matchedRouteId && entry.routeId === matchedRouteId) ||
          entryRoute === target ||
          entryRoute === strippedTarget;
        if (!matchesLine || entry.stopUpdates.length < 2) continue;

        const pts: Array<{ lat: number; lon: number }> = [];
        for (const stu of entry.stopUpdates) {
          const sm = idx.stops.get(stu.stopId);
          if (sm) pts.push({ lat: sm.lat, lon: sm.lon });
        }
        if (pts.length >= 2) {
          return this.routeGeometry.snapStopsToNetwork(
            `${feedId}:line:${target}`,
            cfg.defaultType,
            pts,
          );
        }
      }
    }

    return [];
  }

  async getStopArrivals(
    stopId: string,
    options?: {
      feedId?: string;
      lat?: number;
      lon?: number;
      name?: string;
      includeSiblings?: boolean;
    },
  ): Promise<StopArrivalsResponse> {
    const now = Date.now();
    const candidateVehicles =
      options?.lat !== undefined && options?.lon !== undefined
        ? this.store.queryBBox(
            {
              minLat: options.lat - 0.95,
              maxLat: options.lat + 0.95,
              minLon: options.lon - 1.25,
              maxLon: options.lon + 1.25,
            },
            ['bus', 'tram', 'metro', 'train', 'ship'],
            3000,
          )
        : [];

    const feedIds = new Set<string>();
    if (options?.feedId && this.feedsById.has(options.feedId)) {
      feedIds.add(options.feedId);
    }
    if (options?.lat !== undefined && options?.lon !== undefined) {
      for (const fid of this.discoverFeedsForBBox({
        minLat: options.lat - 0.02,
        maxLat: options.lat + 0.02,
        minLon: options.lon - 0.02,
        maxLon: options.lon + 0.02,
      })) {
        feedIds.add(fid);
      }
    }
    for (const v of candidateVehicles) {
      const src = v.meta?.source || v.id.split(':')[0];
      if (this.feedsById.has(src)) {
        feedIds.add(src);
      }
    }

    const vehiclesByTrip = new Map<string, VehicleRecord>();
    for (const v of candidateVehicles) {
      if (v.meta?.tripId) vehiclesByTrip.set(v.meta.tripId, v);
    }

    let resolvedName = options?.name?.trim() || '';
    let resolvedCode: string | undefined;
    let resolvedDesc: string | undefined;
    let resolvedFeedId = options?.feedId;
    let resolvedLat = options?.lat;
    let resolvedLon = options?.lon;

    // Load feeds & locate primary stop
    const loadedFeeds: Array<{
      feedId: string;
      cfg: TransitFeedConfig;
      staticIdx: CompactGtfsIndex | null;
      tuFeed: CachedTripUpdatesFeed | null;
    }> = [];

    for (const feedId of feedIds) {
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;
      const [staticIdx, tuFeed] = await Promise.all([
        this.loadStaticIndex(cfg),
        this.loadTripUpdates(cfg),
      ]);
      loadedFeeds.push({ feedId, cfg, staticIdx, tuFeed });

      const staticStop = staticIdx?.stops.get(stopId);
      if (staticStop) {
        if (!resolvedName) resolvedName = staticStop.name;
        if (!resolvedCode) resolvedCode = staticStop.code;
        if (!resolvedDesc) resolvedDesc = staticStop.desc;
        if (!resolvedFeedId) resolvedFeedId = feedId;
        if (resolvedLat === undefined) resolvedLat = staticStop.lat;
        if (resolvedLon === undefined) resolvedLon = staticStop.lon;
      }
    }

    // Fallback: if caller omitted lat/lon, query corridor around the static stop coordinates
    if (candidateVehicles.length === 0 && resolvedLat !== undefined && resolvedLon !== undefined) {
      const fallbackVehicles = this.store.queryBBox(
        {
          minLat: resolvedLat - 0.95,
          maxLat: resolvedLat + 0.95,
          minLon: resolvedLon - 1.25,
          maxLon: resolvedLon + 1.25,
        },
        ['bus', 'tram', 'metro', 'train', 'ship'],
        3000,
      );
      for (const v of fallbackVehicles) {
        candidateVehicles.push(v);
        if (v.meta?.tripId) vehiclesByTrip.set(v.meta.tripId, v);
      }
    }

    // Helper that collects arrivals + direction summary for any given single pole (targetStopId)
    const collectForPole = (
      targetStopId: string,
      targetStopCode?: string,
    ): {
      arrivals: StopArrivalInfo[];
      directionLabel?: string;
      headsigns: string[];
      lines: string[];
    } => {
      const poleArrivals: StopArrivalInfo[] = [];
      const seenKeys = new Set<string>();
      const bearings: number[] = [];
      const headsignSet = new Set<string>();
      const lineSet = new Set<string>();

      for (const { feedId, cfg, staticIdx, tuFeed } of loadedFeeds) {
        const originStop = staticIdx?.stops.get(targetStopId);
        const stopMatches = tuFeed?.byStopId.get(targetStopId) ?? [];

        for (const { entry, stopIdx } of stopMatches) {
          const match = entry.stopUpdates[stopIdx];
          const tripId = entry.tripId || '';
          const liveVehicle = tripId ? vehiclesByTrip.get(tripId) : undefined;
          const dedupeKey = liveVehicle ? liveVehicle.id : `${feedId}:${tripId || poleArrivals.length}`;
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);

          const tripMeta = tripId ? staticIdx?.trips.get(tripId) : undefined;
          const rawRId = entry.routeId || tripMeta?.routeId || liveVehicle?.meta?.rawRouteId || '';
          const routeMeta = rawRId ? staticIdx?.routes.get(rawRId) : undefined;

          const classified = cfg.classify
            ? cfg.classify(routeMeta?.shortName || rawRId, '')
            : undefined;
          const vehicleType = liveVehicle?.type ?? classified?.type ?? cfg.defaultType;
          const line =
            classified?.cleanRoute ||
            routeMeta?.shortName ||
            liveVehicle?.meta?.routeId ||
            rawRId ||
            liveVehicle?.callsign ||
            '?';

          lineSet.add(line);

          // Infer travel bearing from this stop -> next stop in StopTimeUpdates
          if (originStop && stopIdx + 1 < entry.stopUpdates.length) {
            const nextStopMeta = staticIdx?.stops.get(entry.stopUpdates[stopIdx + 1].stopId);
            if (nextStopMeta) {
              const d = haversineDistanceMeters(
                originStop.lat,
                originStop.lon,
                nextStopMeta.lat,
                nextStopMeta.lon,
              );
              if (d > 15) {
                bearings.push(
                  computeBearingDegrees(
                    originStop.lat,
                    originStop.lon,
                    nextStopMeta.lat,
                    nextStopMeta.lon,
                  ),
                );
              }
            }
          }

          let dest = tripMeta?.headsign?.trim() || '';
          if (!dest && entry.stopUpdates.length > 0) {
            const lastId = entry.stopUpdates[entry.stopUpdates.length - 1].stopId;
            dest = staticIdx?.stops.get(lastId)?.name || '';
          }
          if (!dest && routeMeta?.longName) {
            dest = routeMeta.longName;
          }
          if (dest) headsignSet.add(dest);

          const realTimeMs = match.arrivalTimeMs;
          const effectiveDelay = match.delaySec ?? entry.delaySec;
          const offsetMs = typeof effectiveDelay === 'number' ? effectiveDelay * 1000 : 0;
          const scheduledTimeMs =
            realTimeMs !== undefined ? realTimeMs - offsetMs : undefined;

          poleArrivals.push({
            tripId: tripId || undefined,
            vehicleId: liveVehicle?.id,
            vehicleType,
            line,
            destination: dest || undefined,
            stopId: targetStopId,
            stopCode: targetStopCode,
            scheduledTimeMs,
            realTimeMs: realTimeMs ?? scheduledTimeMs,
            delaySec: effectiveDelay,
            isCancelled: entry.isCancelled || undefined,
            isLive: Boolean(liveVehicle || realTimeMs !== undefined),
            isPassed: realTimeMs !== undefined ? realTimeMs < now - 30_000 : false,
          });
        }

        // Also check live vehicles currently reporting this exact stopId
        for (const v of candidateVehicles) {
          if (v.meta?.stopId !== targetStopId) continue;
          if (seenKeys.has(v.id)) continue;
          seenKeys.add(v.id);
          const tripMeta = v.meta?.tripId ? staticIdx?.trips.get(v.meta.tripId) : undefined;
          const routeMeta = v.meta?.rawRouteId ? staticIdx?.routes.get(v.meta.rawRouteId) : undefined;
          const line = v.meta?.routeId || routeMeta?.shortName || v.callsign;
          lineSet.add(line);
          const dest = tripMeta?.headsign?.trim() || routeMeta?.longName || undefined;
          if (dest) headsignSet.add(dest);
          if (v.speed > 0.5) bearings.push(v.heading);

          poleArrivals.push({
            tripId: v.meta?.tripId,
            vehicleId: v.id,
            vehicleType: v.type,
            line,
            destination: dest,
            stopId: targetStopId,
            stopCode: targetStopCode,
            isLive: true,
            isPassed: false,
          });
        }

        // Merge scheduled arrivals (e.g. Metro Torino M1, Milano ATM M1-M5, Roma Metro) when RT times are absent
        const schedProvider = this.scheduledStopProviders.get(feedId);
        if (schedProvider) {
          const scheduled = schedProvider(targetStopId, feedId, now);
          for (const sa of scheduled) {
            const key = sa.tripId ? `trip:${sa.tripId}` : `${sa.line}:${sa.scheduledTimeMs}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            lineSet.add(sa.line);
            if (sa.destination) headsignSet.add(sa.destination);
            poleArrivals.push(sa);
          }
        }
      }

      // Circular mean of bearings for accurate compass direction label
      let directionLabel: string | undefined;
      if (bearings.length > 0) {
        let sumSin = 0;
        let sumCos = 0;
        for (const b of bearings) {
          sumSin += Math.sin(b * DEG_TO_RAD);
          sumCos += Math.cos(b * DEG_TO_RAD);
        }
        const avgDeg = Math.atan2(sumSin, sumCos) * RAD_TO_DEG;
        directionLabel = bearingToItalianLabel(avgDeg);
      }

      return {
        arrivals: poleArrivals,
        directionLabel,
        headsigns: Array.from(headsignSet).slice(0, 3),
        lines: Array.from(lineSet),
      };
    };

    const primaryData = collectForPole(stopId, resolvedCode);

    // Discover twin / opposite-direction stops within 80m (or same normalized name within 140m)
    const siblingStops: SiblingStopInfo[] = [];
    if (resolvedLat !== undefined && resolvedLon !== undefined) {
      const normPrimary = normalizeStopName(resolvedName);

      for (const { feedId, staticIdx } of loadedFeeds) {
        if (!staticIdx) continue;
        for (const [candId, meta] of staticIdx.stops) {
          if (candId === stopId) continue;
          // Fast degree pre-filter (~200m)
          if (
            Math.abs(meta.lat - resolvedLat) > 0.002 ||
            Math.abs(meta.lon - resolvedLon) > 0.0028
          ) {
            continue;
          }
          const distM = haversineDistanceMeters(resolvedLat, resolvedLon, meta.lat, meta.lon);
          const sameName = normPrimary.length > 0 && normalizeStopName(meta.name) === normPrimary;

          if (distM <= 80 || (sameName && distM <= 140)) {
            const sibData = collectForPole(candId, meta.code);
            siblingStops.push({
              stopId: candId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              lat: meta.lat,
              lon: meta.lon,
              distanceMeters: Math.round(distM),
              directionLabel: sibData.directionLabel,
              headsigns: sibData.headsigns,
              lines: sibData.lines,
            });
          }
        }
      }

      siblingStops.sort((a, b) => a.distanceMeters - b.distanceMeters);
    }

    const cappedSiblings = siblingStops.slice(0, 4);
    let combinedArrivals = [...primaryData.arrivals];
    const allLinesSet = new Set<string>(primaryData.lines);

    if (options?.includeSiblings && cappedSiblings.length > 0) {
      const primaryTag = [
        resolvedCode ? `#${resolvedCode}` : `#${stopId}`,
        primaryData.directionLabel,
      ]
        .filter(Boolean)
        .join(' · ');
      for (const a of combinedArrivals) {
        a.platformLabel = primaryTag;
      }

      for (const sib of cappedSiblings) {
        const sibData = collectForPole(sib.stopId, sib.stopCode);
        const sibTag = [
          sib.stopCode ? `#${sib.stopCode}` : `#${sib.stopId}`,
          sib.directionLabel || `${sib.distanceMeters}m`,
        ]
          .filter(Boolean)
          .join(' · ');
        for (const l of sibData.lines) allLinesSet.add(l);
        for (const a of sibData.arrivals) {
          a.platformLabel = sibTag;
          combinedArrivals.push(a);
        }
      }
    }

    combinedArrivals.sort((a, b) => {
      const aPassed = a.isPassed ? 1 : 0;
      const bPassed = b.isPassed ? 1 : 0;
      if (aPassed !== bPassed) return aPassed - bPassed;
      const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      return at - bt;
    });

    const finalLines = Array.from(allLinesSet);
    const slicedArrivals = combinedArrivals.slice(0, 45);

    // Build all route shapes serving this station/stop + full set of live vehicles on those routes
    const servingSet = new Set<string>();
    const lineVehicleMap = new Map<string, Set<string>>();
    const lineTypeMap = new Map<string, VehicleType>();
    const lineFeedMap = new Map<string, string>();

    const primaryFeedType = resolvedFeedId ? this.feedsById.get(resolvedFeedId)?.defaultType : undefined;
    for (const a of slicedArrivals) {
      const upperLine = a.line.trim().toUpperCase();
      if (!lineTypeMap.has(upperLine)) lineTypeMap.set(upperLine, a.vehicleType);
      if (a.vehicleId) {
        servingSet.add(a.vehicleId);
        let set = lineVehicleMap.get(upperLine);
        if (!set) {
          set = new Set<string>();
          lineVehicleMap.set(upperLine, set);
        }
        set.add(a.vehicleId);
        const src = a.vehicleId.split(':')[0];
        if (!lineFeedMap.has(upperLine) && this.feedsById.has(src)) {
          lineFeedMap.set(upperLine, src);
        }
      }
    }

    const lineUpperSet = new Set(finalLines.map((l) => l.trim().toUpperCase()));
    const allowedStopTypes = new Set<VehicleType>(lineTypeMap.values());
    if (allowedStopTypes.size === 0 && primaryFeedType) {
      allowedStopTypes.add(primaryFeedType);
    }

    for (const v of candidateVehicles) {
      if (allowedStopTypes.size > 0 && !allowedStopTypes.has(v.type)) continue;
      const vSrc = v.meta?.source || v.id.split(':')[0];
      if (resolvedFeedId && vSrc !== resolvedFeedId && allowedStopTypes.size === 1 && !allowedStopTypes.has('train')) {
        continue;
      }
      const rawLine = (v.meta?.routeId || v.callsign || '').replace(/^(GTT|ATM|ATAC|TRENITALIA)\s+/i, '').trim().toUpperCase();
      const stripped = rawLine.endsWith('U') && rawLine.length > 1 ? rawLine.slice(0, -1) : rawLine;
      const matchedLine = lineUpperSet.has(rawLine) ? rawLine : lineUpperSet.has(stripped) ? stripped : null;
      if (matchedLine) {
        servingSet.add(v.id);
        let set = lineVehicleMap.get(matchedLine);
        if (!set) {
          set = new Set<string>();
          lineVehicleMap.set(matchedLine, set);
        }
        set.add(v.id);
        if (!lineFeedMap.has(matchedLine) && this.feedsById.has(vSrc)) {
          lineFeedMap.set(matchedLine, vSrc);
        }
      }
    }

    // Build unified multi-branch route shapes radiating from this station/stop
    interface BranchCandidate {
      branchKey: string;
      line: string;
      headsign?: string;
      feedId: string;
      vehicleType: VehicleType;
      tripId?: string;
      shapeId?: string;
      stops?: StopLineBranchStop[];
      stopUpdatePoints?: Array<{ lat: number; lon: number }>;
      vehicleIds: Set<string>;
      fromFallback?: boolean;
    }

    const loadedByFeedId = new Map(loadedFeeds.map((f) => [f.feedId, f]));
    const branchCandidates = new Map<string, BranchCandidate>();
    const coveredLines = new Set<string>();

    const registerBranchCandidate = (opts: {
      line: string;
      headsign?: string;
      feedId: string;
      vehicleType: VehicleType;
      tripId?: string;
      vehicleId?: string;
      fromFallback?: boolean;
    }) => {
      const upperLine = opts.line.trim().toUpperCase();
      if (!upperLine || !opts.feedId) return;
      const loaded = loadedByFeedId.get(opts.feedId);
      const staticIdx = loaded?.staticIdx ?? null;
      const tripMeta = opts.tripId ? staticIdx?.trips.get(opts.tripId) : undefined;
      const tuEntry = opts.tripId ? loaded?.tuFeed?.byTripId.get(opts.tripId) : undefined;
      const shapeId = tripMeta?.shapeId;
      const headsign = opts.headsign || tripMeta?.headsign || undefined;
      const branchKey = shapeId
        ? `${opts.feedId}:sh:${shapeId}`
        : headsign
          ? `${opts.feedId}:${upperLine}:hs:${headsign.trim().toUpperCase()}`
          : opts.tripId
            ? `${opts.feedId}:${upperLine}:tr:${opts.tripId}`
            : `${opts.feedId}:${upperLine}:fallback`;

      let existing = branchCandidates.get(branchKey);
      if (!existing) {
        if (branchCandidates.size >= 22) return;
        let stops: StopLineBranchStop[] | undefined;
        let stopUpdatePoints: Array<{ lat: number; lon: number }> | undefined;
        if (tuEntry && tuEntry.stopUpdates.length >= 2 && staticIdx) {
          const pts: Array<{ lat: number; lon: number }> = [];
          const bStops: StopLineBranchStop[] = [];
          for (let idxStu = 0; idxStu < tuEntry.stopUpdates.length; idxStu++) {
            const stu = tuEntry.stopUpdates[idxStu];
            const sm = staticIdx.stops.get(stu.stopId);
            if (!sm) continue;
            pts.push({ lat: sm.lat, lon: sm.lon });
            bStops.push({
              id: stu.stopId,
              name: sm.name,
              lat: sm.lat,
              lon: sm.lon,
              isTerminus: idxStu === tuEntry.stopUpdates.length - 1,
            });
          }
          if (pts.length >= 2) {
            stopUpdatePoints = pts;
            // Sample up to 16 stops preserving station origin & final terminus
            if (bStops.length <= 16) {
              stops = bStops;
            } else {
              const step = Math.ceil(bStops.length / 14);
              stops = bStops.filter(
                (st, idx) =>
                  idx === 0 || idx === bStops.length - 1 || st.id === stopId || idx % step === 0,
              );
            }
          }
        }
        existing = {
          branchKey,
          line: opts.line,
          headsign,
          feedId: opts.feedId,
          vehicleType: opts.vehicleType,
          tripId: opts.tripId,
          shapeId,
          stops,
          stopUpdatePoints,
          vehicleIds: new Set(lineVehicleMap.get(upperLine) ?? []),
          fromFallback: opts.fromFallback,
        };
        branchCandidates.set(branchKey, existing);
        coveredLines.add(upperLine);
      }
      if (opts.vehicleId) existing.vehicleIds.add(opts.vehicleId);
    };

    for (const a of slicedArrivals) {
      const upper = a.line.trim().toUpperCase();
      const vSrc = a.vehicleId?.split(':')[0];
      const fId = (vSrc && this.feedsById.has(vSrc) ? vSrc : undefined) || lineFeedMap.get(upper) || resolvedFeedId || '';
      registerBranchCandidate({
        line: a.line,
        headsign: a.destination,
        feedId: fId,
        vehicleType: a.vehicleType,
        tripId: a.tripId,
        vehicleId: a.vehicleId,
      });
    }

    for (const v of candidateVehicles) {
      if (!servingSet.has(v.id)) continue;
      const vSrc = v.meta?.source || v.id.split(':')[0];
      const rawLine = (v.meta?.routeId || v.callsign || '').replace(/^(GTT|ATM|ATAC|TRENITALIA)\s+/i, '').trim();
      const lineLabel = rawLine.endsWith('U') && rawLine.length > 1 ? rawLine.slice(0, -1) : rawLine;
      if (lineLabel && this.feedsById.has(vSrc)) {
        registerBranchCandidate({
          line: lineLabel,
          feedId: vSrc,
          vehicleType: v.type,
          tripId: v.meta?.tripId,
          vehicleId: v.id,
        });
      }
    }

    for (const lineName of finalLines.slice(0, 12)) {
      const upper = lineName.trim().toUpperCase();
      if (coveredLines.has(upper)) continue;
      const fId = lineFeedMap.get(upper) || resolvedFeedId || '';
      if (!fId) continue;
      registerBranchCandidate({
        line: lineName,
        feedId: fId,
        vehicleType:
          lineTypeMap.get(upper) ||
          this.feedsById.get(fId)?.defaultType ||
          primaryFeedType ||
          'bus',
        fromFallback: true,
      });
    }

    const resolvedRawShapes = await Promise.all(
      Array.from(branchCandidates.values()).map(async (cand): Promise<StopLineShape | null> => {
        const loaded = loadedByFeedId.get(cand.feedId);
        let shape: Array<[number, number]> = [];
        if (cand.shapeId && loaded?.staticIdx) {
          const flat = loaded.staticIdx.shapes.get(cand.shapeId);
          if (flat) {
            for (let i = 0; i < flat.length; i += 2) {
              shape.push([flat[i], flat[i + 1]]);
            }
          }
        }
        if (shape.length < 2 && cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) {
          shape = await this.routeGeometry
            .snapStopsToNetwork(cand.branchKey, cand.vehicleType, cand.stopUpdatePoints)
            .catch(() => []);
        }
        if (shape.length < 2) {
          shape = await this.getLineShape(cand.feedId, cand.line).catch(() => []);
        }
        if (shape.length < 2) return null;

        // If fallback shape came from a wide regional line name (e.g. generic RV), ensure it passes near this station
        if (cand.fromFallback && resolvedLat !== undefined && resolvedLon !== undefined) {
          let minDist = Number.POSITIVE_INFINITY;
          for (let i = 0; i < shape.length; i += Math.max(1, Math.floor(shape.length / 40))) {
            const d = haversineDistanceMeters(resolvedLat, resolvedLon, shape[i][0], shape[i][1]);
            if (d < minDist) minDist = d;
          }
          const maxTolerance = cand.vehicleType === 'train' ? 4_500 : 1_800;
          if (minDist > maxTolerance) return null;
        }

        return {
          line: cand.line,
          branchId: cand.branchKey,
          headsign: cand.headsign,
          vehicleType: cand.vehicleType,
          shape,
          stops: cand.stops,
          vehicleIds: Array.from(cand.vehicleIds),
        };
      }),
    );

    // Deduplicate geometrically identical branches while merging their vehicle IDs
    const dedupedShapesMap = new Map<string, StopLineShape>();
    for (const item of resolvedRawShapes) {
      if (!item) continue;
      const first = item.shape[0];
      const mid = item.shape[Math.floor(item.shape.length / 2)];
      const last = item.shape[item.shape.length - 1];
      const geoSig = `${item.line.toUpperCase()}|${first[0].toFixed(2)},${first[1].toFixed(2)}>${mid[0].toFixed(2)},${mid[1].toFixed(2)}>${last[0].toFixed(2)},${last[1].toFixed(2)}`;
      const prev = dedupedShapesMap.get(geoSig);
      if (!prev) {
        dedupedShapesMap.set(geoSig, item);
      } else {
        const merged = new Set([...prev.vehicleIds, ...item.vehicleIds]);
        prev.vehicleIds = Array.from(merged);
        if ((!prev.stops || prev.stops.length === 0) && item.stops?.length) {
          prev.stops = item.stops;
        }
      }
    }

    const lineShapes = Array.from(dedupedShapesMap.values());

    return {
      stopId,
      stopCode: resolvedCode,
      stopName: resolvedName || stopId,
      desc: resolvedDesc,
      feedId: resolvedFeedId,
      lat: resolvedLat,
      lon: resolvedLon,
      directionLabel: primaryData.directionLabel,
      lines: finalLines,
      siblingStops: cappedSiblings,
      arrivals: slicedArrivals,
      lineShapes,
      servingVehicleIds: Array.from(servingSet),
    };
  }

  private buildTrailRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
  ): VehicleRouteDetails {
    const forwardDist =
      vehicle.type === 'aircraft' ? 45_000 : vehicle.type === 'ship' ? 8_000 : 2_000;
    const projectedPath: Array<[number, number]> =
      vehicle.speed > 0.5
        ? [
            [vehicle.lat, vehicle.lon],
            projectPoint(vehicle.lat, vehicle.lon, vehicle.heading, forwardDist * 0.5),
            projectPoint(vehicle.lat, vehicle.lon, vehicle.heading, forwardDist),
          ]
        : [];

    return {
      vehicleId: vehicle.id,
      routeShortName: vehicle.meta?.routeId,
      destination: vehicle.meta?.origin ? `Origine: ${vehicle.meta.origin}` : undefined,
      previousStops: [],
      upcomingStops: [],
      allStops: [],
      shape: [],
      trail,
      projectedPath,
      source: 'trail',
    };
  }

  private async resolveGtfsRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
    idx: CompactGtfsIndex,
    tuFeed: CachedTripUpdatesFeed | null,
    feedId: string,
    feedCfg?: TransitFeedConfig,
  ): Promise<VehicleRouteDetails> {
    const tripId = vehicle.meta?.tripId || '';
    const rawRouteId = vehicle.meta?.rawRouteId || vehicle.meta?.routeId || '';
    const shortUpper = (vehicle.meta?.routeId || rawRouteId).trim().toUpperCase();
    const strippedRouteId =
      rawRouteId.endsWith('U') && rawRouteId.length > 1 ? rawRouteId.slice(0, -1) : rawRouteId;
    const strippedShort =
      shortUpper.endsWith('U') && shortUpper.length > 1 ? shortUpper.slice(0, -1) : shortUpper;
    const dirId = vehicle.meta?.directionId ?? 0;

    const rawVid = vehicle.meta?.vehicleRawId || '';
    const tuEntry =
      (tripId && tuFeed?.byTripId.get(tripId)) ||
      (rawVid && tuFeed?.byVehicleId.get(rawVid)) ||
      undefined;
    const tuRoute = tuEntry?.routeId || '';

    const tripMeta =
      (tripId ? idx.trips.get(tripId) : undefined) ||
      (rawRouteId ? idx.routeFallbackTrips.get(`${rawRouteId}:${dirId}`) : undefined) ||
      (rawRouteId ? idx.routeFallbackTrips.get(rawRouteId) : undefined) ||
      (strippedRouteId ? idx.routeFallbackTrips.get(`${strippedRouteId}:${dirId}`) : undefined) ||
      (strippedRouteId ? idx.routeFallbackTrips.get(strippedRouteId) : undefined) ||
      (tuRoute ? idx.routeFallbackTrips.get(`${tuRoute}:${dirId}`) : undefined) ||
      (tuRoute ? idx.routeFallbackTrips.get(tuRoute) : undefined) ||
      (shortUpper ? idx.routeFallbackTrips.get(`sn:${shortUpper}:${dirId}`) : undefined) ||
      (shortUpper ? idx.routeFallbackTrips.get(`sn:${shortUpper}`) : undefined) ||
      (strippedShort ? idx.routeFallbackTrips.get(`sn:${strippedShort}:${dirId}`) : undefined) ||
      (strippedShort ? idx.routeFallbackTrips.get(`sn:${strippedShort}`) : undefined);

    const effectiveRouteId = tripMeta?.routeId || tuRoute || rawRouteId;
    const routeMeta = effectiveRouteId ? idx.routes.get(effectiveRouteId) : undefined;

    let shape: Array<[number, number]> = [];
    if (tripMeta?.shapeId) {
      const flat = idx.shapes.get(tripMeta.shapeId);
      if (flat) {
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
      }
    }

    const allStops: RouteStopInfo[] = [];
    const now = Date.now();
    const resolvedTripId = tripId || tuEntry?.tripId || '';

    // Merge static stop_times.txt with GTFS-RT stop updates so BOTH all passed stops and all upcoming stops are complete
    const rtByStopId = new Map<string, (typeof tuEntry extends undefined ? never : NonNullable<typeof tuEntry>['stopUpdates'][number])>();
    const rtBySeq = new Map<number, (typeof tuEntry extends undefined ? never : NonNullable<typeof tuEntry>['stopUpdates'][number])>();
    if (tuEntry) {
      for (const stu of tuEntry.stopUpdates) {
        if (!rtByStopId.has(stu.stopId)) rtByStopId.set(stu.stopId, stu);
        if (stu.sequence !== undefined) rtBySeq.set(stu.sequence, stu);
      }
    }

    const shouldLoadStaticStops =
      Boolean(resolvedTripId) &&
      Boolean(feedCfg?.staticGtfsUrl) &&
      !feedCfg?.staticGtfsUrl?.startsWith('http://localhost') &&
      (!tuEntry || tuEntry.stopUpdates.length <= 2 || !vehicle.meta?.stopSequence || vehicle.meta.stopSequence > 1);

    const staticStops = shouldLoadStaticStops && feedCfg
      ? await this.loadTripStopTimes(feedCfg, resolvedTripId)
      : [];

    if (staticStops.length >= (tuEntry?.stopUpdates.length ?? 0) && staticStops.length >= 2) {
      for (const st of staticStops) {
        const stopMeta = idx.stops.get(st.stopId);
        if (!stopMeta) continue;
        const rt = rtBySeq.get(st.sequence) ?? rtByStopId.get(st.stopId);
        const realTimeMs = rt?.arrivalTimeMs;
        const effectiveDelay = rt?.delaySec ?? tuEntry?.delaySec;
        const scheduledTimeMs =
          st.arrivalSec !== undefined
            ? (() => {
                const d = new Date();
                d.setHours(0, 0, 0, 0);
                return d.getTime() + st.arrivalSec * 1000;
              })()
            : realTimeMs !== undefined && typeof effectiveDelay === 'number'
              ? realTimeMs - effectiveDelay * 1000
              : undefined;

        allStops.push({
          id: st.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: st.sequence,
          arrivalTimeMs: realTimeMs ?? scheduledTimeMs,
          scheduledTimeMs,
          realTimeMs: realTimeMs ?? (typeof effectiveDelay === 'number' && scheduledTimeMs !== undefined ? scheduledTimeMs + effectiveDelay * 1000 : undefined),
          delaySec: effectiveDelay,
        });
      }
    } else if (tuEntry && tuEntry.stopUpdates.length > 0) {
      for (const stu of tuEntry.stopUpdates) {
        const stopMeta = idx.stops.get(stu.stopId);
        if (!stopMeta) continue;
        const realTimeMs = stu.arrivalTimeMs;
        const effectiveDelay = stu.delaySec ?? tuEntry.delaySec;
        const scheduledTimeMs =
          realTimeMs !== undefined && typeof effectiveDelay === 'number'
            ? realTimeMs - effectiveDelay * 1000
            : undefined;
        allStops.push({
          id: stu.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: stu.sequence,
          arrivalTimeMs: realTimeMs,
          scheduledTimeMs,
          realTimeMs,
          delaySec: effectiveDelay,
        });
      }
    } else if (vehicle.meta?.stopId) {
      const singleStop = idx.stops.get(vehicle.meta.stopId);
      if (singleStop) {
        allStops.push({
          id: vehicle.meta.stopId,
          code: singleStop.code,
          name: singleStop.name,
          lat: singleStop.lat,
          lon: singleStop.lon,
          sequence: vehicle.meta.stopSequence,
          isNext: true,
        });
      }
    }

    let nextIdx = -1;
    if (allStops.length > 0) {
      if (vehicle.meta?.stopId) {
        nextIdx = allStops.findIndex((s) => s.id === vehicle.meta?.stopId);
      }
      if (nextIdx === -1 && vehicle.meta?.stopSequence !== undefined) {
        nextIdx = allStops.findIndex(
          (s) => s.sequence !== undefined && s.sequence >= vehicle.meta!.stopSequence!,
        );
      }
      if (nextIdx === -1) {
        nextIdx = allStops.findIndex(
          (s) => s.arrivalTimeMs !== undefined && s.arrivalTimeMs >= now - 30_000,
        );
      }
      if (nextIdx === -1) {
        let bestIdx = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < allStops.length; i++) {
          const d = haversineDistanceMeters(
            vehicle.lat,
            vehicle.lon,
            allStops[i].lat,
            allStops[i].lon,
          );
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        nextIdx = bestDist > 60 && bestIdx + 1 < allStops.length ? bestIdx + 1 : bestIdx;
      }

      allStops.forEach((s, i) => {
        s.isPassed = i < nextIdx;
        s.isNext = i === nextIdx;
      });
    }

    if (shape.length === 0 && allStops.length >= 2) {
      const geomKey = `${feedId}:${effectiveRouteId || tripId || vehicle.id}:${allStops[0]?.id}:${allStops[allStops.length - 1]?.id}`;
      shape = await this.routeGeometry.snapStopsToNetwork(geomKey, vehicle.type, allStops);
    }

    const nextStop = nextIdx >= 0 ? allStops[nextIdx] : undefined;
    const delaySec = nextStop?.delaySec ?? tuEntry?.delaySec;
    this.backfillStopTimes(allStops, delaySec);

    const previousStops = nextIdx > 0 ? allStops.slice(0, nextIdx) : [];
    const upcomingStops = nextIdx >= 0 ? allStops.slice(nextIdx) : [];
    const lastStop = allStops.length > 0 ? allStops[allStops.length - 1] : undefined;

    let destination = tripMeta?.headsign?.trim() || '';
    if (!destination && lastStop) {
      destination = lastStop.name;
    }
    if (!destination && routeMeta?.longName) {
      const parts = routeMeta.longName.split(/\s*[-–→/]\s*/).filter(Boolean);
      destination = parts.length > 1 ? parts[parts.length - 1] : routeMeta.longName;
    }

    return {
      vehicleId: vehicle.id,
      routeShortName: routeMeta?.shortName || vehicle.meta?.routeId,
      routeLongName: routeMeta?.longName || undefined,
      destination: destination || undefined,
      nextStop,
      previousStops,
      upcomingStops,
      allStops,
      shape,
      trail,
      delaySec,
      isCancelled: tuEntry?.isCancelled || undefined,
      source: shape.length > 0 || allStops.length > 0 || Boolean(destination) ? 'gtfs' : 'trail',
    };
  }

  private async loadTripStopTimes(
    feedCfg: TransitFeedConfig,
    tripId: string,
  ): Promise<StaticStopTimeEntry[]> {
    if (!feedCfg.staticGtfsUrl || !tripId) return [];
    const cacheKey = `${feedCfg.id}:${tripId}`;
    const cached = this.tripStopTimesCache.get(cacheKey);
    if (cached) return cached;

    const existing = this.inFlightStopTimes.get(cacheKey);
    if (existing) return existing;

    const promise = (async () => {
      try {
        let tripCol = -1;
        let stopCol = -1;
        let seqCol = -1;
        let arrCol = -1;
        let depCol = -1;
        const rows: StaticStopTimeEntry[] = [];
        let seenTarget = false;

        await streamZipEntryLines(
          feedCfg.staticGtfsUrl!,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const headers = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = headers.indexOf('trip_id');
              stopCol = headers.indexOf('stop_id');
              seqCol = headers.indexOf('stop_sequence');
              arrCol = headers.indexOf('arrival_time');
              depCol = headers.indexOf('departure_time');
              return tripCol >= 0 && stopCol >= 0;
            }
            // Fast raw substring check before expensive CSV tokenization
            if (!line.includes(tripId)) {
              // Most GTFS stop_times.txt group rows contiguously by trip_id; exit early once past block
              if (seenTarget) return false;
              return;
            }
            const cols = parseCsvLine(line);
            if ((cols[tripCol] || '').trim() !== tripId) {
              if (seenTarget) return false;
              return;
            }
            seenTarget = true;
            const stopId = (cols[stopCol] || '').trim();
            if (!stopId) return;
            const sequence = Number(cols[seqCol] || rows.length + 1);
            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            let arrivalSec: number | undefined;
            const epoch = rawTime ? parseGtfsClockToEpochMs(rawTime) : undefined;
            if (epoch !== undefined) {
              const d = new Date();
              d.setHours(0, 0, 0, 0);
              arrivalSec = Math.round((epoch - d.getTime()) / 1000);
            }
            rows.push({ stopId, sequence, arrivalSec });
          },
          feedCfg.headers ?? {},
          18_000,
        );

        rows.sort((a, b) => a.sequence - b.sequence);
        if (rows.length > 0) {
          setBoundedLru(this.tripStopTimesCache, cacheKey, rows, 250);
        }
        return rows;
      } catch {
        return [];
      } finally {
        this.inFlightStopTimes.delete(cacheKey);
      }
    })();

    this.inFlightStopTimes.set(cacheKey, promise);
    return promise;
  }

  private async loadStaticIndex(feedCfg: TransitFeedConfig): Promise<CompactGtfsIndex | null> {
    if (!feedCfg.staticGtfsUrl) return null;

    const existing = this.staticCache.get(feedCfg.id);
    if (existing && Date.now() - existing.createdAt < STATIC_TTL_MS) {
      setBoundedLru(this.staticCache, feedCfg.id, existing, this.maxStaticFeeds);
      return existing;
    }

    const inFlight = this.inFlightStatic.get(feedCfg.id);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        const files = await fetchSelectiveZipEntries(
          feedCfg.staticGtfsUrl!,
          ['routes.txt', 'stops.txt', 'trips.txt', 'shapes.txt'],
          feedCfg.headers ?? {},
          22_000,
        );
        if (files.size === 0) return null;
        const index = buildCompactGtfsIndex(files);
        setBoundedLru(this.staticCache, feedCfg.id, index, this.maxStaticFeeds);
        return index;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[RouteService] Impossibile caricare GTFS statico (${feedCfg.id}): ${msg}`);
        return null;
      } finally {
        this.inFlightStatic.delete(feedCfg.id);
      }
    })();

    this.inFlightStatic.set(feedCfg.id, promise);
    return promise;
  }

  private async loadTripUpdates(feedCfg: TransitFeedConfig): Promise<CachedTripUpdatesFeed | null> {
    if (!feedCfg.tripUpdatesUrl) return null;

    const existing = this.tripUpdatesCache.get(feedCfg.id);
    if (existing && Date.now() - existing.fetchedAt < TRIP_UPDATES_TTL_MS) {
      return existing;
    }

    const inFlight = this.inFlightTripUpdates.get(feedCfg.id);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        const res = await fetch(feedCfg.tripUpdatesUrl!, {
          headers: {
            Accept: 'application/x-protobuf, application/octet-stream',
            'User-Agent': 'GlobalTransit3D/1.0',
            ...(feedCfg.headers ?? {}),
          },
          signal: AbortSignal.timeout(8_000),
        });
        if (!res.ok) return null;

        const buf = new Uint8Array(await res.arrayBuffer());
        const decoded = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf);

        const byTripId = new Map<string, CachedTripUpdateEntry>();
        const byVehicleId = new Map<string, CachedTripUpdateEntry>();
        const byStopId = new Map<
          string,
          Array<{ entry: CachedTripUpdateEntry; stopIdx: number }>
        >();

        for (const entity of decoded.entity) {
          const tu = entity.tripUpdate;
          if (!tu) continue;

          const stopUpdates: CachedTripUpdateEntry['stopUpdates'] = [];
          for (const stu of tu.stopTimeUpdate ?? []) {
            if (!stu.stopId) continue;
            const timeSec = decodeLong(stu.arrival?.time) ?? decodeLong(stu.departure?.time);
            const delaySec =
              typeof stu.arrival?.delay === 'number'
                ? stu.arrival.delay
                : typeof stu.departure?.delay === 'number'
                  ? stu.departure.delay
                  : undefined;

            stopUpdates.push({
              stopId: stu.stopId,
              sequence: typeof stu.stopSequence === 'number' ? stu.stopSequence : undefined,
              arrivalTimeMs: timeSec ? timeSec * 1000 : undefined,
              delaySec,
            });
          }

          const entry: CachedTripUpdateEntry = {
            tripId: tu.trip?.tripId || undefined,
            routeId: tu.trip?.routeId || undefined,
            isCancelled: tu.trip?.scheduleRelationship === 3,
            stopUpdates,
            delaySec: typeof tu.delay === 'number' ? tu.delay : undefined,
          };

          if (tu.trip?.tripId) {
            byTripId.set(tu.trip.tripId, entry);
          }
          if (tu.vehicle?.id) {
            byVehicleId.set(tu.vehicle.id, entry);
          }
          for (let i = 0; i < stopUpdates.length; i++) {
            const sid = stopUpdates[i].stopId;
            let list = byStopId.get(sid);
            if (!list) {
              list = [];
              byStopId.set(sid, list);
            }
            list.push({ entry, stopIdx: i });
          }
        }

        const feedData: CachedTripUpdatesFeed = {
          byTripId,
          byVehicleId,
          byStopId,
          fetchedAt: Date.now(),
        };
        setBoundedLru(this.tripUpdatesCache, feedCfg.id, feedData, 10);
        return feedData;
      } catch {
        return null;
      } finally {
        this.inFlightTripUpdates.delete(feedCfg.id);
      }
    })();

    this.inFlightTripUpdates.set(feedCfg.id, promise);
    return promise;
  }
}
