import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import {
  ALL_FEED_DEFINITIONS,
  FEED_COVERAGE_BOXES,
  type TransitFeedConfig,
} from '../config/transitFeeds.js';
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
  getActiveServiceIdsForDate,
  getZonedDayInfo,
  parseCsvLine,
  type CompactGtfsIndex,
  type GtfsStopMeta,
} from '../utils/gtfsParser.js';
import {
  fetchSelectiveZipEntries,
  streamZipEntryLines,
} from '../utils/zipSelectiveExtractor.js';
import { FlightEnrichmentService } from './flightEnrichmentService.js';
import { GtfsDiskCache } from './gtfsDiskCache.js';
import { RouteGeometryService } from './routeGeometryService.js';
import { ShipEnrichmentService } from './shipEnrichmentService.js';
import { ViaggiatrenoService } from './viaggiatrenoService.js';

interface CachedTripUpdateEntry {
  tripId?: string;
  routeId?: string;
  isCancelled?: boolean;
  stopUpdates: Array<{
    stopId: string;
    sequence?: number;
    arrivalTimeMs?: number;
    delaySec?: number;
    isSkipped?: boolean;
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
const STATIC_GTFS_FILES = [
  'agency.txt',
  'calendar.txt',
  'calendar_dates.txt',
  'routes.txt',
  'stops.txt',
  'trips.txt',
  'shapes.txt',
];
const PRIORITY_PREWARM_FEED_IDS = [
  'torino-gtt',
  'roma-atac',
  'italia-trenitalia',
  'milano-atm',
  'eu-eurostar',
  'fr-trenitalia',
  'de-db-fv',
];

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const OVERLAY_FEED_ALIASES = new Map<string, string>(
  ALL_FEED_DEFINITIONS.filter((d) => Boolean(d.schedule?.overlayFeedId)).map((d) => [
    d.id,
    d.schedule!.overlayFeedId!,
  ]),
);

function bboxesOverlap(a: BoundingBox, b: BoundingBox): boolean {
  return a.minLat <= b.maxLat && a.maxLat >= b.minLat && a.minLon <= b.maxLon && a.maxLon >= b.minLon;
}

function normalizeStopName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeMetroBaseName(name: string): string {
  return normalizeStopName(name)
    .replace(/^(metro|stazione|fermata\s+\d+|m\d+)\s+/g, '')
    .replace(/\s+(metro|m\d+|fs|rf|cap)$/g, '')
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

interface StaticStopArrivalEntry {
  sec: number;
  seq?: number;
}

function parseGtfsClockToSeconds(rawTime: string): number | undefined {
  const m = rawTime.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export class RouteService {
  private readonly store: InMemorySpatialStore;
  private readonly feedsById = new Map<string, TransitFeedConfig>();
  private readonly liveProviders = new Map<string, LiveRouteProvider>();
  private readonly scheduledStopProviders = new Map<string, ScheduledStopProvider>();

  private readonly staticCache = new Map<string, CompactGtfsIndex>();
  private readonly tripUpdatesCache = new Map<string, CachedTripUpdatesFeed>();
  private readonly tripStopTimesCache = new Map<string, StaticStopTimeEntry[]>();
  private readonly stopScheduleCache = new Map<
    string,
    { createdAt: number; byTrip: Map<string, StaticStopArrivalEntry> }
  >();
  private readonly resolvedCache = new Map<
    string,
    { data: VehicleRouteDetails; expiresAt: number }
  >();

  private readonly inFlightStatic = new Map<string, Promise<CompactGtfsIndex | null>>();
  private readonly inFlightTripUpdates = new Map<string, Promise<CachedTripUpdatesFeed | null>>();
  private readonly inFlightStopTimes = new Map<string, Promise<StaticStopTimeEntry[]>>();
  private readonly inFlightStopSchedule = new Map<
    string,
    Promise<Map<string, Map<string, StaticStopArrivalEntry>>>
  >();
  private readonly stopTypeOverrides = new Map<string, Map<string, VehicleType>>();
  private readonly inFlightMetroStops = new Map<string, Promise<void>>();

  private readonly maxStaticFeeds: number;
  private readonly flightEnrichment: FlightEnrichmentService;
  private readonly shipEnrichment: ShipEnrichmentService;
  private readonly routeGeometry: RouteGeometryService;
  private readonly viaggiatreno: ViaggiatrenoService;
  private readonly diskCache: GtfsDiskCache;
  private readonly allowViaggiatreno: boolean;
  private backgroundRefreshTimer: NodeJS.Timeout | null = null;

  constructor(
    store: InMemorySpatialStore,
    feeds: TransitFeedConfig[],
    options?: {
      maxStaticFeeds?: number;
      flightEnrichment?: FlightEnrichmentService;
      shipEnrichment?: ShipEnrichmentService;
      routeGeometry?: RouteGeometryService;
      viaggiatreno?: ViaggiatrenoService;
      diskCache?: GtfsDiskCache;
    },
  ) {
    this.store = store;
    this.maxStaticFeeds = options?.maxStaticFeeds ?? 20;
    this.flightEnrichment = options?.flightEnrichment ?? new FlightEnrichmentService();
    this.shipEnrichment = options?.shipEnrichment ?? new ShipEnrichmentService();
    this.routeGeometry = options?.routeGeometry ?? new RouteGeometryService();
    this.viaggiatreno = options?.viaggiatreno ?? new ViaggiatrenoService();
    this.diskCache = options?.diskCache ?? new GtfsDiskCache();
    this.allowViaggiatreno = Boolean(options?.viaggiatreno) || !process.env.VITEST;
    this.registerFeeds(feeds);
  }

  /**
   * Pre-warms and indexes static GTFS feeds on disk (and priority feeds in memory)
   * with bounded concurrency so the first vehicle or stop click is near-instant.
   */
  async prewarmFeeds(feedIds?: string[], concurrency = 2): Promise<void> {
    if (!this.diskCache.enabled) return;

    const envList = process.env.GTFS_PREWARM_FEEDS
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const explicitIds = feedIds ?? (envList && envList.length > 0 ? envList : undefined);

    const prioritySet = new Set(PRIORITY_PREWARM_FEED_IDS);
    const targets: TransitFeedConfig[] = [];

    if (explicitIds) {
      for (const id of explicitIds) {
        const cfg = this.feedsById.get(id);
        if (cfg?.staticGtfsUrl && !cfg.staticGtfsUrl.startsWith('http://localhost')) {
          targets.push(cfg);
        }
      }
    } else {
      for (const cfg of this.feedsById.values()) {
        if (!cfg.staticGtfsUrl || cfg.staticGtfsUrl.startsWith('http://localhost')) continue;
        targets.push(cfg);
      }
      targets.sort((a, b) => {
        const aPrio = prioritySet.has(a.id) ? 0 : a.country === 'IT' ? 1 : 2;
        const bPrio = prioritySet.has(b.id) ? 0 : b.country === 'IT' ? 1 : 2;
        return aPrio - bPrio;
      });
    }

    if (targets.length === 0) return;

    const workerCount = Math.max(1, Math.min(concurrency, targets.length));
    let cursor = 0;

    const runOne = async (cfg: TransitFeedConfig) => {
      try {
        const warmInRam = Boolean(explicitIds && explicitIds.length <= 4) || prioritySet.has(cfg.id);
        if (warmInRam) {
          await this.loadStaticIndex(cfg);
        } else {
          let files = await this.diskCache.loadStaticFiles(
            cfg.id,
            cfg.staticGtfsUrl!,
            STATIC_GTFS_FILES,
            cfg.headers ?? {},
          );
          if (!files) {
            files = await fetchSelectiveZipEntries(
              cfg.staticGtfsUrl!,
              STATIC_GTFS_FILES,
              cfg.headers ?? {},
              22_000,
            );
            if (files.size > 0) {
              await this.diskCache.saveStaticFiles(
                cfg.id,
                cfg.staticGtfsUrl!,
                files,
                cfg.headers ?? {},
              );
            }
          }
        }
        await this.ensureDiskStopTimes(cfg);
      } catch {
        // Non-fatal: individual feed pre-warm failure never aborts others
      }
    };

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < targets.length) {
          const next = targets[cursor++];
          if (next) await runOne(next);
        }
      }),
    );
  }

  startBackgroundCacheRefresh(): void {
    if (!this.diskCache.enabled || this.backgroundRefreshTimer) return;
    this.backgroundRefreshTimer = setInterval(() => {
      void this.prewarmFeeds();
    }, STATIC_TTL_MS);
    this.backgroundRefreshTimer.unref();
  }

  stopBackgroundCacheRefresh(): void {
    if (this.backgroundRefreshTimer) {
      clearInterval(this.backgroundRefreshTimer);
      this.backgroundRefreshTimer = null;
    }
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

  registerStopTypeOverrides(feedId: string, overrides: Map<string, VehicleType>): void {
    this.stopTypeOverrides.set(feedId, overrides);
    const idx = this.staticCache.get(feedId);
    if (idx) {
      const metroIds = idx.metroStopIds ?? new Set<string>();
      for (const [stopId, vType] of overrides) {
        if (vType === 'metro') metroIds.add(stopId);
      }
      if (metroIds.size > 0) idx.metroStopIds = metroIds;
    }
  }

  private static canonicalStationBaseId(stopId: string): string {
    return stopId.replace(/:(station|platform:.*|p:.*)$/i, '');
  }

  private resolveStopVehicleType(
    feedId: string,
    stopId: string,
    stopName: string,
    cfg: TransitFeedConfig,
    idx?: CompactGtfsIndex | null,
  ): VehicleType {
    const baseId = RouteService.canonicalStationBaseId(stopId);
    const overrides = this.stopTypeOverrides.get(feedId);
    const override = overrides?.get(stopId) ?? overrides?.get(baseId);
    if (override) return override;
    if (idx?.metroStopIds?.has(stopId) || idx?.metroStopIds?.has(baseId)) return 'metro';
    if (feedId === 'torino-gtt' && /^METRO\b/i.test(stopName.trim())) return 'metro';
    return cfg.defaultType;
  }

  /** Allows tests to pre-seed a static GTFS index without network calls */
  seedStaticIndex(feedId: string, index: CompactGtfsIndex): void {
    const overrides = this.stopTypeOverrides.get(feedId);
    if (overrides) {
      const metroIds = index.metroStopIds ?? new Set<string>();
      for (const [stopId, vType] of overrides) {
        if (vType === 'metro') metroIds.add(stopId);
      }
      if (metroIds.size > 0) index.metroStopIds = metroIds;
    }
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
      if (vehicle.type === 'ship') {
        const enriched = await this.shipEnrichment.buildEnrichedShipRoute(vehicle, trail);
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: enriched, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
        return enriched;
      }
      return this.buildTrailRoute(vehicle, trail);
    }

    const [staticIdx, tripUpdates] = await Promise.all([
      this.loadStaticIndex(feedCfg),
      this.loadTripUpdates(feedCfg),
    ]);

    if (!staticIdx) {
      if (vehicle.type === 'ship') {
        const enriched = await this.shipEnrichment.buildEnrichedShipRoute(vehicle, trail);
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: enriched, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
        return enriched;
      }
      return this.buildTrailRoute(vehicle, trail);
    }

    let resolved = await this.resolveGtfsRoute(
      vehicle,
      trail,
      staticIdx,
      tripUpdates,
      feedId,
      feedCfg,
    );
    if (vehicle.type === 'ship') {
      resolved = await this.shipEnrichment.enrichExistingRoute(vehicle, resolved);
    }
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

    // Check pre-seeded static caches first (only if their coverage overlaps this bbox)
    for (const feedId of this.staticCache.keys()) {
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;
      if (!cfg.coverageBbox || bboxesOverlap(bbox, cfg.coverageBbox)) {
        feedIds.add(feedId);
      }
    }

    // Check configured city coverages (loaded from JSON + dynamic feed registrations)
    const seenCovIds = new Set<string>();
    for (const cov of FEED_COVERAGE_BOXES) {
      seenCovIds.add(cov.feedId);
      if (bboxesOverlap(bbox, cov.bbox) && this.feedsById.has(cov.feedId)) {
        feedIds.add(cov.feedId);
      }
    }
    for (const [feedId, cfg] of this.feedsById) {
      if (seenCovIds.has(feedId) || !cfg.coverageBbox) continue;
      if (bboxesOverlap(bbox, cfg.coverageBbox)) {
        feedIds.add(feedId);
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

        for (const [stopId, meta] of idx.stops as Map<string, GtfsStopMeta>) {
          if (
            meta.lat >= bbox.minLat &&
            meta.lat <= bbox.maxLat &&
            meta.lon >= bbox.minLon &&
            meta.lon <= bbox.maxLon
          ) {
            // Skip explicit platform sub-stops (:platform:1, :p:2) so tracks don't clutter station pins
            if (/:(platform:|p:)/i.test(stopId)) continue;
            // Skip parent :station wrapper if the canonical base stopId (used by trip-updates) is also present
            const baseId = RouteService.canonicalStationBaseId(stopId);
            if ((meta.locationType === 1 || /:station$/i.test(stopId)) && baseId !== stopId && idx.stops.has(baseId)) {
              continue;
            }
            const vehicleType = this.resolveStopVehicleType(feedId, stopId, meta.name, cfg, idx);
            rawStops.push({
              stopId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              vehicleType,
              lat: meta.lat,
              lon: meta.lon,
            });
          }
        }
      }),
    );

    if (rawStops.length === 0) return [];

    // Deduplicate overlapping station pins (e.g. Trenitalia + Italo + Eurostar/SNCF/DB at the same station)
    const pinPriority = (s: MapStopPin): number => {
      let p = 0;
      if (
        s.feedId === 'italia-trenitalia' ||
        s.feedId === 'eu-eurostar' ||
        s.feedId === 'fr-sncf' ||
        s.feedId === 'de-db-fv' ||
        /-metro$/i.test(s.feedId)
      ) {
        p += 4;
      }
      if (!/:(station|platform:|p:)/i.test(s.stopId)) p += 2;
      if (s.stopCode) p += 1;
      return p;
    };
    const dedupedStops: MapStopPin[] = [];
    for (const cand of rawStops) {
      if (cand.vehicleType === 'train' || cand.vehicleType === 'metro') {
        const candNorm = normalizeStopName(cand.stopName);
        const candMetroNorm = cand.vehicleType === 'metro' ? normalizeMetroBaseName(cand.stopName) : candNorm;
        const candBase = RouteService.canonicalStationBaseId(cand.stopId);
        let merged = false;
        for (let i = 0; i < dedupedStops.length; i++) {
          const prev = dedupedStops[i];
          if (prev.vehicleType !== cand.vehicleType) continue;
          const dist = haversineDistanceMeters(cand.lat, cand.lon, prev.lat, prev.lon);
          const sameName = candNorm.length > 0 && candNorm === normalizeStopName(prev.stopName);
          const sameMetroName =
            cand.vehicleType === 'metro' &&
            candMetroNorm.length > 0 &&
            candMetroNorm === normalizeMetroBaseName(prev.stopName);
          const isDuplicateStation =
            cand.vehicleType === 'train'
              ? (prev.feedId === cand.feedId &&
                  RouteService.canonicalStationBaseId(prev.stopId) === candBase &&
                  dist <= 350) ||
                (sameName && dist <= 280) ||
                (prev.feedId !== cand.feedId && dist <= 130)
              : (prev.feedId === cand.feedId && RouteService.canonicalStationBaseId(prev.stopId) === candBase && dist <= 220) ||
                ((sameName || sameMetroName) && dist <= 135);
          if (isDuplicateStation) {
            if (pinPriority(cand) > pinPriority(prev)) {
              dedupedStops[i] = cand;
            }
            merged = true;
            break;
          }
        }
        if (merged) continue;
      }
      dedupedStops.push(cand);
    }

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
    for (const s of dedupedStops) {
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
      if (cfg.defaultType === 'train' && tokens.some((t) => t.length >= 3)) {
        feedsToEnsure.add(fid);
      }
    }

    if (lat !== undefined && lon !== undefined) {
      for (const fid of this.discoverFeedsForBBox({
        minLat: lat - 0.15,
        maxLat: lat + 0.15,
        minLon: lon - 0.2,
        maxLon: lon + 0.2,
      }).slice(0, 5)) {
        feedsToEnsure.add(fid);
      }
    }

    if (feedsToEnsure.size > 0) {
      await Promise.all(
        Array.from(feedsToEnsure)
          .slice(0, 8)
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
        if (/:(platform:|p:)/i.test(stopId)) continue;
        const baseId = RouteService.canonicalStationBaseId(stopId);
        if ((meta.locationType === 1 || /:station$/i.test(stopId)) && baseId !== stopId && idx.stops.has(baseId)) {
          continue;
        }
        const resolvedVehicleType = this.resolveStopVehicleType(feedId, stopId, meta.name, cfg, idx);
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
              vehicleType: resolvedVehicleType,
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
            vehicleType: resolvedVehicleType,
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
    const requestedFeedId = options?.feedId
      ? OVERLAY_FEED_ALIASES.get(options.feedId) ?? options.feedId
      : undefined;
    const hasKnownRequestedFeed = Boolean(requestedFeedId && this.feedsById.has(requestedFeedId));
    if (hasKnownRequestedFeed && requestedFeedId) {
      feedIds.add(requestedFeedId);
    }

    const requestedFeedCfg = requestedFeedId ? this.feedsById.get(requestedFeedId) : undefined;
    const isTrainOnlyQuery =
      requestedFeedCfg?.defaultType === 'train' || /:(station|platform:|p:)/i.test(stopId);

    // Only fan out to neighboring/regional feeds when caller didn't specify a local feed,
    // requested a train station, or explicitly asked to merge sibling feeds.
    const needsDiscovery =
      !hasKnownRequestedFeed || isTrainOnlyQuery || options?.includeSiblings === true;
    if (needsDiscovery) {
      if (options?.lat !== undefined && options?.lon !== undefined) {
        for (const fid of this.discoverFeedsForBBox({
          minLat: options.lat - 0.02,
          maxLat: options.lat + 0.02,
          minLon: options.lon - 0.02,
          maxLon: options.lon + 0.02,
        })) {
          feedIds.add(fid);
        }
        // Only treat very close vehicles (~2.5 km) as stop-feed hints, never ~200 km corridor traffic
        for (const v of candidateVehicles) {
          if (
            Math.abs(v.lat - options.lat) > 0.025 ||
            Math.abs(v.lon - options.lon) > 0.025
          ) {
            continue;
          }
          const src = v.meta?.source || v.id.split(':')[0];
          if (this.feedsById.has(src)) {
            feedIds.add(src);
          }
        }
      }
    }

    const vehiclesByTrip = new Map<string, VehicleRecord>();
    for (const v of candidateVehicles) {
      if (v.meta?.tripId) vehiclesByTrip.set(v.meta.tripId, v);
    }

    let resolvedName = options?.name?.trim() || '';
    let resolvedCode: string | undefined;
    let resolvedDesc: string | undefined;
    let resolvedFeedId = requestedFeedId;
    let resolvedLat = options?.lat;
    let resolvedLon = options?.lon;
    let resolvedParentStation: string | undefined;
    const baseStopId = RouteService.canonicalStationBaseId(stopId);

    const activeFeedIds = Array.from(feedIds).filter((fid) => {
      const cfg = this.feedsById.get(fid);
      if (!cfg) return false;
      if (isTrainOnlyQuery && cfg.defaultType !== 'train') return false;
      return true;
    });

    const loadedPairs = await Promise.all(
      activeFeedIds.map(async (feedId) => {
        const cfg = this.feedsById.get(feedId)!;
        const [staticIdx, tuFeed] = await Promise.all([
          this.loadStaticIndex(cfg),
          this.loadTripUpdates(cfg),
        ]);
        return { feedId, cfg, staticIdx, tuFeed };
      }),
    );

    const loadedFeeds: Array<{
      feedId: string;
      cfg: TransitFeedConfig;
      staticIdx: CompactGtfsIndex | null;
      tuFeed: CachedTripUpdatesFeed | null;
    }> = [];

    for (const item of loadedPairs) {
      const { feedId, staticIdx } = item;
      loadedFeeds.push(item);

      const staticStop = staticIdx?.stops.get(stopId) ?? staticIdx?.stops.get(baseStopId);
      if (staticStop) {
        if (!resolvedName) resolvedName = staticStop.name;
        if (!resolvedCode) resolvedCode = staticStop.code;
        if (!resolvedDesc) resolvedDesc = staticStop.desc;
        if (!resolvedFeedId) resolvedFeedId = feedId;
        if (resolvedLat === undefined) resolvedLat = staticStop.lat;
        if (resolvedLon === undefined) resolvedLon = staticStop.lon;
        if (!resolvedParentStation && staticStop.parentStation) {
          resolvedParentStation = staticStop.parentStation;
        }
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

    const loadedFeedIdSet = new Set(loadedFeeds.map((f) => f.feedId));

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
          if (match.isSkipped) continue;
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
          const isMetroRoute =
            routeMeta?.routeType === 1 || routeMeta?.routeType === 401 || routeMeta?.routeType === 402;
          const resolvedStopType = this.resolveStopVehicleType(
            feedId,
            targetStopId,
            originStop?.name || '',
            cfg,
            staticIdx,
          );
          const vehicleType =
            liveVehicle?.type ??
            (isMetroRoute ? 'metro' : classified?.type) ??
            resolvedStopType ??
            cfg.defaultType;
          let line =
            classified?.cleanRoute ||
            routeMeta?.shortName ||
            liveVehicle?.meta?.routeId ||
            rawRId ||
            liveVehicle?.callsign ||
            '?';

          if (feedId === 'fr-sncf' && targetStopId.startsWith('StopPoint:OCE')) {
            if (/OCEOUIGO/i.test(targetStopId)) line = 'OUIGO';
            else if (/OCETGV\s*INOUI/i.test(targetStopId)) line = 'TGV';
            else if (/OCELyria/i.test(targetStopId)) line = 'Lyria';
            else if (/OCEICE/i.test(targetStopId)) line = 'ICE';
            else if (/OCEINTERCITES\s+de\s+nuit/i.test(targetStopId)) line = 'ICN';
            else if (/OCEINTERCITES/i.test(targetStopId)) line = 'IC';
            else if (/OCETrain/i.test(targetStopId) && (!line || line === '?' || line.length > 5)) {
              line = 'TER';
            }
          } else if (feedId === 'fr-trenitalia' && /^\d{3,5}$/.test(rawRId)) {
            line = `FR ${rawRId}`;
          }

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
          if ((!dest || /^\d{3,6}$/.test(dest)) && entry.stopUpdates.length > 0) {
            const lastId = entry.stopUpdates[entry.stopUpdates.length - 1].stopId;
            dest = staticIdx?.stops.get(lastId)?.name || dest;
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
          const enRouteBeforeStop =
            liveVehicle?.meta?.stopSequence !== undefined &&
            match.sequence !== undefined &&
            liveVehicle.meta.stopSequence <= match.sequence;

          poleArrivals.push({
            tripId: tripId || undefined,
            vehicleId: liveVehicle?.id,
            vehicleType,
            line,
            operator: liveVehicle?.meta?.operator || cfg.operator,
            source: liveVehicle?.meta?.source || feedId,
            destination: dest || undefined,
            stopId: targetStopId,
            stopCode: targetStopCode,
            scheduledTimeMs,
            realTimeMs: realTimeMs ?? scheduledTimeMs,
            delaySec: effectiveDelay,
            isCancelled: entry.isCancelled || undefined,
            isLive: Boolean(liveVehicle || realTimeMs !== undefined || effectiveDelay !== undefined),
            isPassed: enRouteBeforeStop
              ? false
              : realTimeMs !== undefined
                ? realTimeMs < now - 90_000
                : false,
          });
        }

        // Also check live vehicles currently reporting this exact stopId
        for (const v of candidateVehicles) {
          if (v.meta?.stopId !== targetStopId) continue;
          const vSrc = v.meta?.source || v.id.split(':')[0];
          if (vSrc !== feedId && loadedFeedIdSet.has(vSrc)) continue;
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
            operator: v.meta?.operator || cfg.operator,
            source: v.meta?.source || feedId,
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
    const primaryAliasIds = [baseStopId, resolvedParentStation].filter(
      (id): id is string => Boolean(id && id !== stopId),
    );
    const primarySeenKeys = new Set<string>(
      primaryData.arrivals.map(
        (a) => `${a.vehicleId ?? a.tripId ?? ''}|${a.line}|${a.scheduledTimeMs ?? a.realTimeMs ?? ''}`,
      ),
    );
    for (const aliasId of primaryAliasIds) {
      const aliasData = collectForPole(aliasId, resolvedCode);
      for (const l of aliasData.lines) {
        if (!primaryData.lines.includes(l)) primaryData.lines.push(l);
      }
      for (const h of aliasData.headsigns) {
        if (!primaryData.headsigns.includes(h)) primaryData.headsigns.push(h);
      }
      if (!primaryData.directionLabel && aliasData.directionLabel) {
        primaryData.directionLabel = aliasData.directionLabel;
      }
      for (const a of aliasData.arrivals) {
        const k = `${a.vehicleId ?? a.tripId ?? ''}|${a.line}|${a.scheduledTimeMs ?? a.realTimeMs ?? ''}`;
        if (!primarySeenKeys.has(k)) {
          primarySeenKeys.add(k);
          primaryData.arrivals.push(a);
        }
      }
    }

    const primaryFeedCfg = resolvedFeedId ? this.feedsById.get(resolvedFeedId) : undefined;
    const primaryStaticIdx = resolvedFeedId
      ? loadedFeeds.find((f) => f.feedId === resolvedFeedId)?.staticIdx
      : undefined;
    const primaryStopType =
      primaryFeedCfg && resolvedFeedId
        ? this.resolveStopVehicleType(resolvedFeedId, stopId, resolvedName, primaryFeedCfg, primaryStaticIdx)
        : undefined;
    const isMetroStop = primaryStopType === 'metro';
    const isTrainStation =
      primaryStopType === 'train' ||
      primaryFeedCfg?.defaultType === 'train' ||
      /:(station|platform:|p:)/i.test(stopId);

    // Discover twin / opposite-direction stops with strict mode isolation:
    // surface bus/tram stops never absorb nearby metro/train platforms (~50-80m away).
    const siblingStops: SiblingStopInfo[] = [];
    const seenSiblingKeys = new Set<string>([
      `${resolvedFeedId ?? ''}:${stopId}`,
      ...primaryAliasIds.map((aid) => `${resolvedFeedId ?? ''}:${aid}`),
    ]);
    if (resolvedLat !== undefined && resolvedLon !== undefined) {
      const normPrimary = normalizeStopName(resolvedName);
      const normMetroPrimary = isMetroStop ? normalizeMetroBaseName(resolvedName) : normPrimary;
      const degLat = isTrainStation ? 0.0045 : 0.0022;
      const degLon = isTrainStation ? 0.006 : 0.003;

      for (const { feedId, cfg, staticIdx } of loadedFeeds) {
        if (!staticIdx) continue;
        for (const [candId, meta] of staticIdx.stops) {
          const sibKey = `${feedId}:${candId}`;
          if (seenSiblingKeys.has(sibKey)) continue;
          // Fast degree pre-filter
          if (
            Math.abs(meta.lat - resolvedLat) > degLat ||
            Math.abs(meta.lon - resolvedLon) > degLon
          ) {
            continue;
          }
          const sibType = this.resolveStopVehicleType(feedId, candId, meta.name, cfg, staticIdx);
          if (isTrainStation && sibType !== 'train') {
            continue;
          }
          if (isMetroStop && sibType !== 'metro') {
            continue;
          }
          if (!isTrainStation && !isMetroStop && (sibType === 'metro' || sibType === 'train')) {
            continue;
          }
          const distM = haversineDistanceMeters(resolvedLat, resolvedLon, meta.lat, meta.lon);
          const sameName = normPrimary.length > 0 && normalizeStopName(meta.name) === normPrimary;
          const sameMetroName =
            isMetroStop &&
            normMetroPrimary.length > 0 &&
            normalizeMetroBaseName(meta.name) === normMetroPrimary;
          const isDirectChild =
            isTrainStation &&
            sibType === 'train' &&
            Boolean(meta.parentStation) &&
            (meta.parentStation === stopId ||
              meta.parentStation === baseStopId ||
              meta.parentStation === resolvedParentStation);
          const sameBase =
            RouteService.canonicalStationBaseId(candId) === baseStopId && distM <= 450;
          const crossFeedTrain = isTrainStation && sibType === 'train' && feedId !== resolvedFeedId && distM <= 160;
          const matchedTrainRadius = isTrainStation && sibType === 'train' && sameName && distM <= 380;
          const matchedMetroRadius = isMetroStop && sibType === 'metro' && (sameName || sameMetroName) && distM <= 160;

          if (
            isDirectChild ||
            sameBase ||
            crossFeedTrain ||
            matchedTrainRadius ||
            matchedMetroRadius ||
            distM <= 80 ||
            (sameName && distM <= 140)
          ) {
            seenSiblingKeys.add(sibKey);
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

      siblingStops.sort((a, b) => {
        const aScore = a.lines.length > 0 ? 0 : 1;
        const bScore = b.lines.length > 0 ? 0 : 1;
        if (aScore !== bScore) return aScore - bScore;
        return a.distanceMeters - b.distanceMeters;
      });
    }

    const cappedSiblings = siblingStops.slice(0, 6);
    const arrivalSiblings = isTrainStation ? siblingStops.slice(0, 24) : cappedSiblings;
    const mergeSiblings = options?.includeSiblings ?? (isTrainStation || isMetroStop);
    let combinedArrivals = [...primaryData.arrivals];
    const allLinesSet = new Set<string>(primaryData.lines);

    if (mergeSiblings && arrivalSiblings.length > 0) {
      const resolveStaticPlatformCode = (sid: string): string | undefined => {
        for (const idx of this.staticCache.values()) {
          const p = idx.stops.get(sid)?.platformCode;
          if (p) return p;
        }
        return undefined;
      };
      const formatPlatformTag = (
        sid: string,
        code: string | undefined,
        dirLabel: string | undefined,
        distM?: number,
      ): string | undefined => {
        if (isTrainStation) {
          const platMatch = /:(?:platform|p):([A-Za-z0-9]+)/i.exec(sid);
          if (platMatch?.[1]) return `Bin. ${platMatch[1]}`;
          const platCode = resolveStaticPlatformCode(sid);
          if (platCode) return /^bin/i.test(platCode) ? platCode : `Bin. ${platCode}`;
          return undefined;
        }
        return (
          [
            code ? `#${code}` : `#${sid}`,
            dirLabel || (distM !== undefined ? `${distM}m` : undefined),
          ]
            .filter(Boolean)
            .join(' · ') || undefined
        );
      };

      const primaryTag = formatPlatformTag(stopId, resolvedCode, primaryData.directionLabel);
      for (const a of combinedArrivals) {
        a.platformLabel = primaryTag;
      }

      for (const sib of arrivalSiblings) {
        const sibData = collectForPole(sib.stopId, sib.stopCode);
        const sibTag = formatPlatformTag(sib.stopId, sib.stopCode, sib.directionLabel, sib.distanceMeters);
        for (const l of sibData.lines) allLinesSet.add(l);
        for (const a of sibData.arrivals) {
          a.platformLabel = sibTag;
          combinedArrivals.push(a);
        }
      }
    }

    // Backfill static stop_times.txt to build the complete daily timetable & fill missing RT timestamps
    const poleIdsToResolve = new Set<string>([
      stopId,
      ...(mergeSiblings ? arrivalSiblings.map((s) => s.stopId) : []),
    ]);

    if (poleIdsToResolve.size > 0) {
      const seenTripKeys = new Set<string>(
        combinedArrivals
          .map((a) => (a.tripId ? `${a.stopId ?? stopId}:${a.tripId}` : ''))
          .filter(Boolean),
      );
      const platformByStop = new Map<string, string | undefined>();
      for (const a of combinedArrivals) {
        if (a.stopId && a.platformLabel && !platformByStop.has(a.stopId)) {
          platformByStop.set(a.stopId, a.platformLabel);
        }
      }

      for (const { feedId, cfg, staticIdx, tuFeed } of loadedFeeds) {
        if (!cfg.staticGtfsUrl || cfg.staticGtfsUrl.startsWith('http://localhost')) continue;
        if (this.scheduledStopProviders.has(feedId)) continue;

        const matchingStopsForFeed = new Set<string>();
        for (const pid of poleIdsToResolve) {
          if (staticIdx?.stops.has(pid)) matchingStopsForFeed.add(pid);
        }
        if (matchingStopsForFeed.size === 0) continue;

        const stopSchedules = await this.loadStaticStopTimesForStops(cfg, matchingStopsForFeed);
        if (stopSchedules.size === 0) continue;

        const dayInfo = getZonedDayInfo(staticIdx?.agencyTimezone, now);
        const activeToday = staticIdx
          ? getActiveServiceIdsForDate(staticIdx, dayInfo.today, dayInfo.weekdayIdx)
          : null;
        const activeYesterday = staticIdx
          ? getActiveServiceIdsForDate(staticIdx, dayInfo.yesterday, dayInfo.yesterdayWeekdayIdx)
          : null;

        const resolveSchedEpoch = (tripId: string, sec: number): number | null => {
          const serviceId = staticIdx?.trips.get(tripId)?.serviceId;
          const okToday = !activeToday || !serviceId || activeToday.has(serviceId);
          const todayMs = dayInfo.midnightEpochMs + sec * 1000;
          if (okToday && (!activeYesterday || sec < 86400 || Math.abs(todayMs - now) < 6 * 3600_000)) {
            return todayMs;
          }
          if (sec >= 86400) {
            const okYest = !activeYesterday || !serviceId || activeYesterday.has(serviceId);
            const yestMs = dayInfo.yesterdayMidnightEpochMs + sec * 1000;
            if (okYest && Math.abs(yestMs - now) < 4 * 3600_000) return yestMs;
          }
          return okToday ? todayMs : null;
        };

        // 1) Fill scheduled & realTimeMs onto existing RT / live entries that lacked timestamps
        for (const a of combinedArrivals) {
          if (a.scheduledTimeMs !== undefined && a.realTimeMs !== undefined) continue;
          if (!a.tripId || !a.stopId) continue;
          const byTrip = stopSchedules.get(a.stopId);
          const schedEntry = byTrip?.get(a.tripId);
          if (!schedEntry) continue;
          const schedMs = dayInfo.midnightEpochMs + schedEntry.sec * 1000;
          const delayMs = typeof a.delaySec === 'number' ? a.delaySec * 1000 : 0;
          a.scheduledTimeMs = schedMs;
          a.realTimeMs = schedMs + delayMs;
          const liveVehicle = vehiclesByTrip.get(a.tripId);
          const enRouteBeforeStop =
            liveVehicle?.meta?.stopSequence !== undefined &&
            schedEntry.seq !== undefined &&
            liveVehicle.meta.stopSequence <= schedEntry.seq;
          a.isPassed = enRouteBeforeStop ? false : (a.realTimeMs ?? a.scheduledTimeMs) < now - 90_000;
        }

        // 2) Add upcoming scheduled trips (and late in-progress trips) active on today's GTFS service calendar
        const addedStatic: StopArrivalInfo[] = [];
        for (const [sid, byTrip] of stopSchedules) {
          const stopMeta = staticIdx?.stops.get(sid);
          const platformLabel = platformByStop.get(sid);
          const resolvedStopType = this.resolveStopVehicleType(
            feedId,
            sid,
            stopMeta?.name || resolvedName || '',
            cfg,
            staticIdx,
          );
          for (const [tripId, schedEntry] of byTrip) {
            const key = `${sid}:${tripId}`;
            if (seenTripKeys.has(key)) continue;

            const tripMeta = staticIdx?.trips.get(tripId);
            const routeMeta = tripMeta ? staticIdx?.routes.get(tripMeta.routeId) : undefined;
            const isMetroRoute =
              routeMeta?.routeType === 1 ||
              routeMeta?.routeType === 401 ||
              routeMeta?.routeType === 402;
            if (!isMetroStop && !isTrainStation && resolvedStopType !== 'metro' && isMetroRoute) {
              continue;
            }

            const tuEntry = tuFeed?.byTripId.get(tripId);
            const tuStopMatch = tuEntry?.stopUpdates.find((su) => su.stopId === sid);
            if (tuStopMatch?.isSkipped) continue;

            const schedMs = resolveSchedEpoch(tripId, schedEntry.sec);
            if (schedMs === null) continue;

            const liveVehicle = vehiclesByTrip.get(tripId);
            const enRouteBeforeStop =
              liveVehicle?.meta?.stopSequence !== undefined &&
              schedEntry.seq !== undefined &&
              liveVehicle.meta.stopSequence <= schedEntry.seq;

            const effDelay = tuStopMatch?.delaySec ?? tuEntry?.delaySec;
            let rtMs =
              tuStopMatch?.arrivalTimeMs ??
              (typeof effDelay === 'number' ? schedMs + effDelay * 1000 : schedMs);

            if (enRouteBeforeStop && rtMs < now) {
              const stopsAway = Math.max(1, (schedEntry.seq ?? 1) - (liveVehicle!.meta!.stopSequence ?? 0));
              rtMs = Math.max(rtMs, now + Math.min(25, stopsAway) * 60_000);
            }

            const endOfServiceMs = dayInfo.midnightEpochMs + 29 * 3600_000;
            // Skip stale post-midnight leftovers from yesterday's service day
            if (schedMs < dayInfo.midnightEpochMs && rtMs < now - 35 * 60_000) continue;
            if (schedMs > endOfServiceMs) continue;

            const isPassed = enRouteBeforeStop
              ? false
              : rtMs < (liveVehicle ? now - 35 * 60_000 : now - 90_000);

            const rawShort = routeMeta?.shortName || tripMeta?.routeId || '';
            const classified = cfg.classify ? cfg.classify(rawShort, '') : undefined;
            const line = classified?.cleanRoute || rawShort || '?';
            const vType =
              (isMetroRoute ? 'metro' : classified?.type) ?? resolvedStopType ?? cfg.defaultType;

            seenTripKeys.add(key);
            allLinesSet.add(line);
            addedStatic.push({
              tripId,
              vehicleId: liveVehicle?.id,
              vehicleType: liveVehicle?.type ?? vType,
              line,
              operator: liveVehicle?.meta?.operator || cfg.operator,
              source: liveVehicle?.meta?.source || feedId,
              destination: tripMeta?.headsign?.trim() || routeMeta?.longName || undefined,
              stopId: sid,
              stopCode: stopMeta?.code,
              platformLabel,
              scheduledTimeMs: schedMs,
              realTimeMs: rtMs,
              delaySec: effDelay ?? (enRouteBeforeStop && rtMs > schedMs ? Math.round((rtMs - schedMs) / 1000) : undefined),
              isCancelled: tuEntry?.isCancelled || undefined,
              isLive: Boolean(liveVehicle || tuEntry),
              isPassed,
            });
          }
        }
        addedStatic.sort((a, b) => {
          const aPassed = a.isPassed ? 1 : 0;
          const bPassed = b.isPassed ? 1 : 0;
          if (aPassed !== bPassed) return aPassed - bPassed;
          return (a.realTimeMs ?? a.scheduledTimeMs ?? 0) - (b.realTimeMs ?? b.scheduledTimeMs ?? 0);
        });
        combinedArrivals.push(...addedStatic.slice(0, 600));
      }
    }

    // Deduplicate redundant untimed (--:--) entries whenever timed arrivals exist for the same line/direction
    const timedLineDestKeys = new Set<string>();
    for (const a of combinedArrivals) {
      if ((a.realTimeMs ?? a.scheduledTimeMs) !== undefined) {
        timedLineDestKeys.add(`${a.line}|${a.destination || ''}`);
      }
    }
    const untimedCountPerKey = new Map<string, number>();
    combinedArrivals = combinedArrivals.filter((a) => {
      if ((a.realTimeMs ?? a.scheduledTimeMs) !== undefined) return true;
      const k = `${a.line}|${a.destination || ''}`;
      if (timedLineDestKeys.has(k)) return false;
      const count = untimedCountPerKey.get(k) ?? 0;
      if (count >= 1) return false;
      untimedCountPerKey.set(k, count + 1);
      return true;
    });

    combinedArrivals.sort((a, b) => {
      const aPassed = a.isPassed ? 1 : 0;
      const bPassed = b.isPassed ? 1 : 0;
      if (aPassed !== bPassed) return aPassed - bPassed;
      const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      return at - bt;
    });

    // Guarantee per-line fairness across upcoming trips while keeping the full daily timetable
    const perLinePicked = new Map<string, number>();
    const guaranteed: StopArrivalInfo[] = [];
    const overflow: StopArrivalInfo[] = [];
    for (const a of combinedArrivals) {
      if (!a.isPassed) {
        const count = perLinePicked.get(a.line) ?? 0;
        if (count < 12) {
          guaranteed.push(a);
          perLinePicked.set(a.line, count + 1);
          continue;
        }
      }
      overflow.push(a);
    }
    const maxArrivals = 600;
    const slicedArrivals = [...guaranteed, ...overflow]
      .slice(0, maxArrivals)
      .sort((a, b) => {
        const aPassed = a.isPassed ? 1 : 0;
        const bPassed = b.isPassed ? 1 : 0;
        if (aPassed !== bPassed) return aPassed - bPassed;
        const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
        const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
        return at - bt;
      });

    if (
      isTrainStation &&
      resolvedName &&
      this.allowViaggiatreno &&
      typeof resolvedLat === 'number' &&
      typeof resolvedLon === 'number' &&
      resolvedLat >= 35 &&
      resolvedLat <= 48 &&
      resolvedLon >= 6 &&
      resolvedLon <= 19 &&
      slicedArrivals.some((a) => !a.platformLabel || /^(?:TRAIN|REG|R|TRENO)$/i.test(a.line.trim()))
    ) {
      const hints = await this.viaggiatreno.getStationTrainHints(resolvedName);
      if (hints.size > 0) {
        for (const a of slicedArrivals) {
          const candidates = [a.line, a.tripId, a.vehicleId].filter(Boolean) as string[];
          let hint;
          for (const raw of candidates) {
            const matches = raw.match(/\d{3,6}/g);
            if (!matches) continue;
            for (const num of matches) {
              const found = hints.get(num);
              if (found) {
                hint = found;
                break;
              }
            }
            if (hint) break;
          }
          if (!hint) continue;
          if (!a.platformLabel && hint.platform) {
            a.platformLabel = /^bin/i.test(hint.platform) ? hint.platform : `Bin. ${hint.platform}`;
          }
          if (hint.category && /^(?:TRAIN|REG|R|TRENO)$/i.test(a.line.trim())) {
            a.line = hint.category;
            allLinesSet.add(a.line);
          }
        }
      }
    }

    const finalLines = Array.from(allLinesSet);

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
      const rawLine = (v.meta?.routeId || v.callsign || '').replace(/^(GTT|ATM|ATAC|TRENITALIA|ITALO)\s+/i, '').trim().toUpperCase();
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

    const sampleBranchStops = (
      stopIds: string[],
      staticIdx: CompactGtfsIndex,
    ): {
      stops?: StopLineBranchStop[];
      stopUpdatePoints?: Array<{ lat: number; lon: number }>;
    } => {
      const pts: Array<{ lat: number; lon: number }> = [];
      const bStops: StopLineBranchStop[] = [];
      for (let i = 0; i < stopIds.length; i++) {
        const sid = stopIds[i];
        const sm = staticIdx.stops.get(sid);
        if (!sm) continue;
        pts.push({ lat: sm.lat, lon: sm.lon });
        bStops.push({
          id: sid,
          name: sm.name,
          lat: sm.lat,
          lon: sm.lon,
          isTerminus: i === stopIds.length - 1,
        });
      }
      if (pts.length < 2) return {};
      const stops =
        bStops.length <= 16
          ? bStops
          : bStops.filter(
              (st, idx) =>
                idx === 0 ||
                idx === bStops.length - 1 ||
                st.id === stopId ||
                idx % Math.ceil(bStops.length / 14) === 0,
            );
      return { stops, stopUpdatePoints: pts };
    };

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
      const effRouteId = tripMeta?.routeId || tuEntry?.routeId;
      const effDir = tripMeta?.directionId ?? 0;
      const fallbackShapeTrip = effRouteId
        ? staticIdx?.routeFallbackTrips.get(`${effRouteId}:${effDir}`) ||
          staticIdx?.routeFallbackTrips.get(effRouteId)
        : undefined;
      const shapeId = tripMeta?.shapeId || fallbackShapeTrip?.shapeId || undefined;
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
        const maxBranches = isTrainStation ? 28 : 22;
        if (branchCandidates.size >= maxBranches) return;
        let stops: StopLineBranchStop[] | undefined;
        let stopUpdatePoints: Array<{ lat: number; lon: number }> | undefined;
        if (tuEntry && tuEntry.stopUpdates.length >= 2 && staticIdx) {
          const sampled = sampleBranchStops(
            tuEntry.stopUpdates.map((stu) => stu.stopId),
            staticIdx,
          );
          stops = sampled.stops;
          stopUpdatePoints = sampled.stopUpdatePoints;
        } else if (opts.tripId && staticIdx) {
          const cachedTripStops = this.tripStopTimesCache.get(`${opts.feedId}:${opts.tripId}`);
          if (cachedTripStops && cachedTripStops.length >= 2) {
            const sampled = sampleBranchStops(
              cachedTripStops.map((st) => st.stopId),
              staticIdx,
            );
            stops = sampled.stops;
            stopUpdatePoints = sampled.stopUpdatePoints;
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

    // Batch-fetch missing static trip stop sequences concurrently per feed so every train branch gets full stops in a single pass
    const missingByFeed = new Map<string, Set<string>>();
    for (const cand of branchCandidates.values()) {
      if (cand.shapeId || (cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) || !cand.tripId) {
        continue;
      }
      const loaded = loadedByFeedId.get(cand.feedId);
      if (
        loaded?.staticIdx &&
        loaded.cfg.staticGtfsUrl &&
        !loaded.cfg.staticGtfsUrl.startsWith('http://localhost')
      ) {
        let set = missingByFeed.get(cand.feedId);
        if (!set) {
          set = new Set<string>();
          missingByFeed.set(cand.feedId, set);
        }
        set.add(cand.tripId);
      }
    }
    if (missingByFeed.size > 0) {
      const batchResults = await Promise.all(
        Array.from(missingByFeed.entries()).map(async ([fId, tripIds]) => {
          const loaded = loadedByFeedId.get(fId);
          if (!loaded) return [fId, new Map<string, StaticStopTimeEntry[]>()] as const;
          const stopsMap = await Promise.race([
            this.loadBatchTripStopTimes(loaded.cfg, tripIds).catch(
              () => new Map<string, StaticStopTimeEntry[]>(),
            ),
            new Promise<Map<string, StaticStopTimeEntry[]>>((resolve) =>
              setTimeout(() => resolve(new Map()), 2500),
            ),
          ]);
          return [fId, stopsMap] as const;
        }),
      );
      const batchByFeed = new Map(batchResults);
      for (const cand of branchCandidates.values()) {
        if (cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) continue;
        if (!cand.tripId) continue;
        const staticIdx = loadedByFeedId.get(cand.feedId)?.staticIdx;
        const rows = batchByFeed.get(cand.feedId)?.get(cand.tripId);
        if (!staticIdx || !rows || rows.length < 2) continue;
        const sampled = sampleBranchStops(
          rows.map((st) => st.stopId),
          staticIdx,
        );
        cand.stops = sampled.stops ?? cand.stops;
        cand.stopUpdatePoints = sampled.stopUpdatePoints;
      }
    }

    let urbanSnapBudget = 3;
    const branchSnapJobs = Array.from(branchCandidates.values()).map((cand) => ({
      cand,
      allowNetworkSnap:
        isTrainStation || cand.vehicleType === 'train' || urbanSnapBudget-- > 0,
    }));

    const resolvedRawShapes = await Promise.all(
      branchSnapJobs.map(async ({ cand, allowNetworkSnap }): Promise<StopLineShape | null> => {
        const loaded = loadedByFeedId.get(cand.feedId);
        let shape: Array<[number, number]> = [];
        for (const vid of cand.vehicleIds) {
          const cachedRoute = this.resolvedCache.get(vid);
          if (cachedRoute && cachedRoute.expiresAt > now && cachedRoute.data.shape.length >= 2) {
            shape = cachedRoute.data.shape;
            if (!cand.stops && cachedRoute.data.allStops.length >= 2) {
              cand.stops = cachedRoute.data.allStops.slice(0, 16).map((st, idx, arr) => ({
                id: st.id,
                name: st.name,
                lat: st.lat,
                lon: st.lon,
                isTerminus: idx === arr.length - 1,
              }));
            }
            break;
          }
        }
        if (shape.length < 2 && cand.shapeId && loaded?.staticIdx) {
          const flat = loaded.staticIdx.shapes.get(cand.shapeId);
          if (flat) {
            for (let i = 0; i < flat.length; i += 2) {
              shape.push([flat[i], flat[i + 1]]);
            }
          }
        }
        if (shape.length < 2 && cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) {
          const cachedShape = this.routeGeometry.getCachedShape(cand.branchKey);
          if (cachedShape && cachedShape.length >= 2) {
            shape = cachedShape;
          } else if (allowNetworkSnap) {
            const isRail = cand.vehicleType === 'train';
            const snapTimeoutMs = isRail ? 900 : 650;
            const snapped = await Promise.race([
              this.routeGeometry
                .snapStopsToNetwork(cand.branchKey, cand.vehicleType, cand.stopUpdatePoints, {
                  allowSegmentedFallback: false,
                  maxWaypoints: isRail ? 12 : 14,
                  timeoutMs: snapTimeoutMs,
                })
                .catch(() => [] as Array<[number, number]>),
              new Promise<Array<[number, number]>>((resolve) =>
                setTimeout(() => resolve([]), snapTimeoutMs + 200),
              ),
            ]);
            shape =
              snapped.length >= 2 ? snapped : cand.stopUpdatePoints.map((p) => [p.lat, p.lon]);
          } else {
            shape = cand.stopUpdatePoints.map((p) => [p.lat, p.lon]);
          }
        }
        if (shape.length < 2 && !cand.fromFallback) {
          shape = await Promise.race([
            this.getLineShape(cand.feedId, cand.line).catch(() => []),
            new Promise<Array<[number, number]>>((resolve) => setTimeout(() => resolve([]), 1000)),
          ]);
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
      destination:
        vehicle.meta?.destination ||
        (vehicle.meta?.origin ? `Origine: ${vehicle.meta.origin}` : undefined),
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

    const exactTripMeta = tripId ? idx.trips.get(tripId) : undefined;
    const matchedExactTrip = Boolean(exactTripMeta);
    const tripMeta =
      exactTripMeta ||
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
    const dayInfo = getZonedDayInfo(idx.agencyTimezone, now);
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
      !feedCfg?.staticGtfsUrl?.startsWith('http://localhost');

    const staticStops = shouldLoadStaticStops && feedCfg
      ? await this.loadTripStopTimes(feedCfg, resolvedTripId)
      : [];

    if (staticStops.length >= 2) {
      for (const st of staticStops) {
        const stopMeta = idx.stops.get(st.stopId);
        if (!stopMeta) continue;
        const rt = rtBySeq.get(st.sequence) ?? rtByStopId.get(st.stopId);
        const realTimeMs = rt?.arrivalTimeMs;
        const effectiveDelay = rt?.delaySec ?? tuEntry?.delaySec;
        const scheduledTimeMs =
          st.arrivalSec !== undefined
            ? (() => {
                const baseMidnight =
                  st.arrivalSec >= 86_400 &&
                  Math.abs(dayInfo.yesterdayMidnightEpochMs + st.arrivalSec * 1000 - now) <
                    Math.abs(dayInfo.midnightEpochMs + st.arrivalSec * 1000 - now)
                    ? dayInfo.yesterdayMidnightEpochMs
                    : dayInfo.midnightEpochMs;
                return baseMidnight + st.arrivalSec * 1000;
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
      if (nextIdx === -1 && matchedExactTrip) {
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

      // Align stale/fallback static schedules with current clock while preserving inter-stop run times
      const hasLiveStopTimes = Boolean(tuEntry?.stopUpdates.some((stu) => stu.arrivalTimeMs !== undefined));
      const lastStopTimeMs =
        allStops[allStops.length - 1]?.realTimeMs ?? allStops[allStops.length - 1]?.scheduledTimeMs;
      const firstStopTimeMs = allStops[0]?.realTimeMs ?? allStops[0]?.scheduledTimeMs;
      const anchorStop = allStops[Math.max(0, nextIdx)];
      const anchorMs = anchorStop?.scheduledTimeMs ?? anchorStop?.arrivalTimeMs;
      const isStaleFallbackSchedule =
        !hasLiveStopTimes &&
        anchorMs !== undefined &&
        ((!matchedExactTrip && Math.abs(anchorMs - now) > 12 * 60_000) ||
          (lastStopTimeMs !== undefined && lastStopTimeMs < now - 15 * 60_000) ||
          (firstStopTimeMs !== undefined && firstStopTimeMs > now + 3 * 3600_000));

      if (isStaleFallbackSchedule && anchorMs !== undefined) {
        const shiftMs = now + 60_000 - anchorMs;
        for (const s of allStops) {
          if (s.scheduledTimeMs !== undefined) s.scheduledTimeMs += shiftMs;
          if (s.realTimeMs !== undefined) s.realTimeMs += shiftMs;
          if (s.arrivalTimeMs !== undefined) s.arrivalTimeMs += shiftMs;
        }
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

  private async ensureDiskStopTimes(feedCfg: TransitFeedConfig): Promise<boolean> {
    if (
      !this.diskCache.enabled ||
      !feedCfg.staticGtfsUrl ||
      feedCfg.staticGtfsUrl.startsWith('http://localhost')
    ) {
      return false;
    }
    return this.diskCache.ensureStopTimesIndexed(
      feedCfg.id,
      feedCfg.staticGtfsUrl,
      feedCfg.headers ?? {},
    );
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
        if (this.diskCache.enabled) {
          let diskRows = await this.diskCache.lookupTripStops(feedCfg.id, tripId);
          if (!diskRows && (await this.ensureDiskStopTimes(feedCfg))) {
            diskRows = await this.diskCache.lookupTripStops(feedCfg.id, tripId);
          }
          if (diskRows) {
            if (diskRows.length > 0) {
              setBoundedLru(this.tripStopTimesCache, cacheKey, diskRows, 250);
            }
            return diskRows;
          }
        }

        let tripCol = -1;
        let stopCol = -1;
        let seqCol = -1;
        let arrCol = -1;
        let depCol = -1;
        const rows: StaticStopTimeEntry[] = [];
        let seenTarget = false;
        let prevSampleTrip = '';
        let sameTripPairs = 0;
        let diffTripPairs = 0;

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
            // Detect whether stop_times.txt is grouped by trip_id (standard) vs sorted by stop_id (e.g. GTT Torino)
            if (lineIdx <= 300) {
              const sampleCols = parseCsvLine(line);
              const sampleTrip = (sampleCols[tripCol] || '').trim();
              if (prevSampleTrip) {
                if (sampleTrip === prevSampleTrip) sameTripPairs++;
                else diffTripPairs++;
              }
              prevSampleTrip = sampleTrip;
            }
            const isGroupedByTrip = lineIdx > 250 && sameTripPairs > diffTripPairs;
            // Fast raw substring check before expensive CSV tokenization
            if (!line.includes(tripId)) {
              if (seenTarget && isGroupedByTrip) return false;
              return;
            }
            const cols = parseCsvLine(line);
            if ((cols[tripCol] || '').trim() !== tripId) {
              if (seenTarget && isGroupedByTrip) return false;
              return;
            }
            seenTarget = true;
            const stopId = (cols[stopCol] || '').trim();
            if (!stopId) return;
            const sequence = Number(cols[seqCol] || rows.length + 1);
            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            const arrivalSec = rawTime ? parseGtfsClockToSeconds(rawTime) : undefined;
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

  /**
   * Streams stop_times.txt once for a batch of trip_ids and caches each trip's stops in `tripStopTimesCache`.
   */
  private async loadBatchTripStopTimes(
    feedCfg: TransitFeedConfig,
    tripIds: Set<string>,
  ): Promise<Map<string, StaticStopTimeEntry[]>> {
    const result = new Map<string, StaticStopTimeEntry[]>();
    if (!feedCfg.staticGtfsUrl || tripIds.size === 0) return result;

    const missing = new Set<string>();
    const inflightWait: Array<Promise<void>> = [];
    for (const tid of tripIds) {
      const cacheKey = `${feedCfg.id}:${tid}`;
      const cached = this.tripStopTimesCache.get(cacheKey);
      if (cached) {
        result.set(tid, cached);
        continue;
      }
      const existing = this.inFlightStopTimes.get(cacheKey);
      if (existing) {
        inflightWait.push(
          existing.then((rows) => {
            if (rows.length > 0) result.set(tid, rows);
          }),
        );
      } else {
        missing.add(tid);
      }
    }
    if (inflightWait.length > 0) await Promise.all(inflightWait);
    if (missing.size === 0) return result;

    if (this.diskCache.enabled) {
      let diskMap = await this.diskCache.lookupBatchTripStops(feedCfg.id, missing);
      if (!diskMap && (await this.ensureDiskStopTimes(feedCfg))) {
        diskMap = await this.diskCache.lookupBatchTripStops(feedCfg.id, missing);
      }
      if (diskMap) {
        for (const [tid, rows] of diskMap) {
          if (rows.length > 0) {
            setBoundedLru(this.tripStopTimesCache, `${feedCfg.id}:${tid}`, rows, 250);
            result.set(tid, rows);
          }
        }
        return result;
      }
    }

    if (missing.size === 1) {
      const onlyTid = Array.from(missing)[0];
      const rows = await this.loadTripStopTimes(feedCfg, onlyTid);
      if (rows.length > 0) result.set(onlyTid, rows);
      return result;
    }

    try {
      let tripCol = -1;
      let stopCol = -1;
      let seqCol = -1;
      let arrCol = -1;
      let depCol = -1;
      const missingArr = Array.from(missing);
      const rowsByTrip = new Map<string, StaticStopTimeEntry[]>();

      await streamZipEntryLines(
        feedCfg.staticGtfsUrl,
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
          let maybeHit = false;
          for (let i = 0; i < missingArr.length; i++) {
            if (line.includes(missingArr[i])) {
              maybeHit = true;
              break;
            }
          }
          if (!maybeHit) return;

          const cols = parseCsvLine(line);
          const tid = (cols[tripCol] || '').trim();
          if (!missing.has(tid)) return;
          const stopId = (cols[stopCol] || '').trim();
          if (!stopId) return;

          let list = rowsByTrip.get(tid);
          if (!list) {
            list = [];
            rowsByTrip.set(tid, list);
          }
          const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
          list.push({
            stopId,
            sequence: Number(cols[seqCol] || list.length + 1),
            arrivalSec: rawTime ? parseGtfsClockToSeconds(rawTime) : undefined,
          });
        },
        feedCfg.headers ?? {},
        18_000,
      );

      for (const [tid, rows] of rowsByTrip) {
        rows.sort((a, b) => a.sequence - b.sequence);
        if (rows.length > 0) {
          setBoundedLru(this.tripStopTimesCache, `${feedCfg.id}:${tid}`, rows, 250);
          result.set(tid, rows);
        }
      }
    } catch {
      // Partial or skipped batch static lookup falls back to GTFS-RT stop updates
    }
    return result;
  }

  /**
   * Streams stop_times.txt once for a set of stop_ids (cached in a bounded LRU map)
   * so stop arrival boards always get scheduled times even when GTFS-RT omits timestamps.
   */
  private async loadStaticStopTimesForStops(
    feedCfg: TransitFeedConfig,
    stopIds: Set<string>,
  ): Promise<Map<string, Map<string, StaticStopArrivalEntry>>> {
    const result = new Map<string, Map<string, StaticStopArrivalEntry>>();
    if (!feedCfg.staticGtfsUrl || stopIds.size === 0) return result;

    const now = Date.now();
    const missing = new Set<string>();
    for (const sid of stopIds) {
      const key = `${feedCfg.id}:${sid}`;
      const cached = this.stopScheduleCache.get(key);
      if (cached && now - cached.createdAt < STATIC_TTL_MS) {
        result.set(sid, cached.byTrip);
      } else {
        missing.add(sid);
      }
    }
    if (missing.size === 0) return result;

    const flightKey = `${feedCfg.id}:${Array.from(missing).sort().join(',')}`;
    const existing = this.inFlightStopSchedule.get(flightKey);
    if (existing) {
      const resolved = await existing;
      for (const [sid, map] of resolved) result.set(sid, map);
      return result;
    }

    const promise = (async () => {
      const fetched = new Map<string, Map<string, StaticStopArrivalEntry>>();
      for (const sid of missing) fetched.set(sid, new Map<string, StaticStopArrivalEntry>());

      try {
        if (this.diskCache.enabled) {
          let diskArrivals = await this.diskCache.lookupStopsArrivals(feedCfg.id, missing);
          if (!diskArrivals) {
            const readyInTime = await Promise.race([
              this.ensureDiskStopTimes(feedCfg),
              new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 900)),
            ]);
            if (readyInTime) {
              diskArrivals = await this.diskCache.lookupStopsArrivals(feedCfg.id, missing);
            }
          }
          if (diskArrivals) {
            for (const [sid, byTrip] of diskArrivals) {
              fetched.set(sid, byTrip);
              setBoundedLru(
                this.stopScheduleCache,
                `${feedCfg.id}:${sid}`,
                { createdAt: Date.now(), byTrip },
                300,
              );
            }
            return fetched;
          }
        }

        let tripCol = -1;
        let stopCol = -1;
        let arrCol = -1;
        let depCol = -1;
        let seqCol = -1;
        const missingArr = Array.from(missing);

        await streamZipEntryLines(
          feedCfg.staticGtfsUrl!,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const headers = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = headers.indexOf('trip_id');
              stopCol = headers.indexOf('stop_id');
              arrCol = headers.indexOf('arrival_time');
              depCol = headers.indexOf('departure_time');
              seqCol = headers.indexOf('stop_sequence');
              return tripCol >= 0 && stopCol >= 0;
            }

            // Quick substring check avoids expensive CSV tokenization on non-matching lines
            let maybeHit = false;
            for (let i = 0; i < missingArr.length; i++) {
              if (line.includes(missingArr[i])) {
                maybeHit = true;
                break;
              }
            }
            if (!maybeHit) return;

            const cols = parseCsvLine(line);
            const sid = (cols[stopCol] || '').trim();
            const map = fetched.get(sid);
            if (!map) return;

            const tid = (cols[tripCol] || '').trim();
            if (!tid) return;

            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            const sec = rawTime ? parseGtfsClockToSeconds(rawTime) : undefined;
            if (sec !== undefined && !map.has(tid)) {
              const rawSeq = seqCol >= 0 ? Number(cols[seqCol]) : NaN;
              map.set(tid, {
                sec,
                seq: Number.isFinite(rawSeq) ? rawSeq : undefined,
              });
            }
          },
          feedCfg.headers ?? {},
          8_000,
        );

        for (const [sid, byTrip] of fetched) {
          setBoundedLru(
            this.stopScheduleCache,
            `${feedCfg.id}:${sid}`,
            { createdAt: Date.now(), byTrip },
            300,
          );
        }
      } catch {
        // Ignore transient stop_times errors cleanly
      } finally {
        this.inFlightStopSchedule.delete(flightKey);
      }
      return fetched;
    })();

    this.inFlightStopSchedule.set(flightKey, promise);
    const resolved = await promise;
    for (const [sid, map] of resolved) result.set(sid, map);
    return result;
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
        let files = await this.diskCache.loadStaticFiles(
          feedCfg.id,
          feedCfg.staticGtfsUrl!,
          STATIC_GTFS_FILES,
          feedCfg.headers ?? {},
        );
        let fetchedFromNetwork = false;
        if (!files) {
          files = await fetchSelectiveZipEntries(
            feedCfg.staticGtfsUrl!,
            STATIC_GTFS_FILES,
            feedCfg.headers ?? {},
            22_000,
          );
          fetchedFromNetwork = true;
        }
        if (files.size === 0) return null;
        if (fetchedFromNetwork) {
          await this.diskCache.saveStaticFiles(
            feedCfg.id,
            feedCfg.staticGtfsUrl!,
            files,
            feedCfg.headers ?? {},
          );
        }
        const index = buildCompactGtfsIndex(files);
        const overrides = this.stopTypeOverrides.get(feedCfg.id);
        if (overrides) {
          const metroIds = index.metroStopIds ?? new Set<string>();
          for (const [stopId, vType] of overrides) {
            if (vType === 'metro') metroIds.add(stopId);
          }
          if (metroIds.size > 0) index.metroStopIds = metroIds;
        }
        setBoundedLru(this.staticCache, feedCfg.id, index, this.maxStaticFeeds);
        void this.ensureDiskStopTimes(feedCfg);
        if (
          index.hasMetroRoutes &&
          !index.metroStopIds &&
          !feedCfg.staticGtfsUrl!.startsWith('http://localhost')
        ) {
          await Promise.race([
            this.populateMetroStopsFromGtfs(feedCfg, index),
            new Promise<void>((resolve) => setTimeout(resolve, 600)),
          ]);
        }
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

  private async populateMetroStopsFromGtfs(
    feedCfg: TransitFeedConfig,
    index: CompactGtfsIndex,
  ): Promise<void> {
    if (!feedCfg.staticGtfsUrl || index.metroStopIds) return;
    const inflight = this.inFlightMetroStops.get(feedCfg.id);
    if (inflight) return inflight;

    const task = (async () => {
      try {
        const metroRouteIds = new Set<string>();
        for (const [routeId, meta] of index.routes) {
          if (meta.routeType === 1 || meta.routeType === 401 || meta.routeType === 402) {
            metroRouteIds.add(routeId);
          }
        }
        if (metroRouteIds.size === 0) return;

        const metroTripIds = new Set<string>();
        for (const [tripId, tMeta] of index.trips) {
          if (metroRouteIds.has(tMeta.routeId)) {
            metroTripIds.add(tripId);
          }
        }
        if (metroTripIds.size === 0) return;

        const metroStops = new Set<string>();
        if (this.diskCache.enabled) {
          const diskMap = await this.diskCache.lookupBatchTripStops(feedCfg.id, metroTripIds);
          if (diskMap) {
            for (const rows of diskMap.values()) {
              for (const row of rows) {
                metroStops.add(row.stopId);
                const parent = index.stops.get(row.stopId)?.parentStation;
                if (parent) metroStops.add(parent);
              }
            }
            if (metroStops.size > 0) {
              index.metroStopIds = metroStops;
            }
            return;
          }
        }

        let tripCol = -1;
        let stopCol = -1;
        await streamZipEntryLines(
          feedCfg.staticGtfsUrl!,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const headers = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = headers.indexOf('trip_id');
              stopCol = headers.indexOf('stop_id');
              return tripCol >= 0 && stopCol >= 0;
            }
            const cols = parseCsvLine(line);
            const tid = (cols[tripCol] || '').trim();
            if (!metroTripIds.has(tid)) return;
            const sid = (cols[stopCol] || '').trim();
            if (!sid) return;
            metroStops.add(sid);
            const parent = index.stops.get(sid)?.parentStation;
            if (parent) metroStops.add(parent);
          },
          feedCfg.headers ?? {},
          18_000,
        );

        if (metroStops.size > 0) {
          index.metroStopIds = metroStops;
        }
      } catch {
        // Non-fatal: surface classification continues
      } finally {
        this.inFlightMetroStops.delete(feedCfg.id);
      }
    })();

    this.inFlightMetroStops.set(feedCfg.id, task);
    return task;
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
          let propagatedDelaySec: number | undefined =
            typeof tu.delay === 'number' && tu.delay !== 0 ? tu.delay : undefined;

          for (const stu of tu.stopTimeUpdate ?? []) {
            if (!stu.stopId) continue;
            const timeSec = decodeLong(stu.arrival?.time) ?? decodeLong(stu.departure?.time);
            const explicitDelay =
              typeof stu.arrival?.delay === 'number'
                ? stu.arrival.delay
                : typeof stu.departure?.delay === 'number'
                  ? stu.departure.delay
                  : undefined;

            if (explicitDelay !== undefined) {
              propagatedDelaySec = explicitDelay;
            }
            const delaySec = explicitDelay ?? propagatedDelaySec;

            stopUpdates.push({
              stopId: stu.stopId,
              sequence: typeof stu.stopSequence === 'number' ? stu.stopSequence : undefined,
              arrivalTimeMs: timeSec ? timeSec * 1000 : undefined,
              delaySec,
              isSkipped: stu.scheduleRelationship === 1 ? true : undefined,
            });
          }

          const entryDelaySec =
            typeof tu.delay === 'number' && tu.delay !== 0
              ? tu.delay
              : propagatedDelaySec ?? (typeof tu.delay === 'number' ? tu.delay : undefined);

          const entry: CachedTripUpdateEntry = {
            tripId: tu.trip?.tripId || undefined,
            routeId: tu.trip?.routeId || undefined,
            isCancelled: tu.trip?.scheduleRelationship === 3,
            stopUpdates,
            delaySec: entryDelaySec,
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
