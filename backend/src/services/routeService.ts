import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import type { TransitFeedConfig } from '../config/transitFeeds.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  RouteStopInfo,
  StopArrivalInfo,
  StopArrivalsResponse,
  VehicleRecord,
  VehicleRouteDetails,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';
import { buildCompactGtfsIndex, type CompactGtfsIndex } from '../utils/gtfsParser.js';
import { fetchSelectiveZipEntries } from '../utils/zipSelectiveExtractor.js';

interface CachedTripUpdateEntry {
  tripId?: string;
  routeId?: string;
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
  fetchedAt: number;
}

const STATIC_TTL_MS = 6 * 60 * 60 * 1000; // 6 hours
const TRIP_UPDATES_TTL_MS = 20_000;       // 20 seconds
const RESOLVED_TTL_MS = 15_000;           // 15 seconds

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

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
  if (val && typeof val === 'object' && 'toNumber' in val && typeof (val as { toNumber: () => number }).toNumber === 'function') {
    return (val as { toNumber: () => number }).toNumber();
  }
  if (typeof val === 'string' && val.length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

export class RouteService {
  private readonly store: InMemorySpatialStore;
  private readonly feedsById = new Map<string, TransitFeedConfig>();

  private readonly staticCache = new Map<string, CompactGtfsIndex>();
  private readonly tripUpdatesCache = new Map<string, CachedTripUpdatesFeed>();
  private readonly resolvedCache = new Map<string, { data: VehicleRouteDetails; expiresAt: number }>();

  private readonly inFlightStatic = new Map<string, Promise<CompactGtfsIndex | null>>();
  private readonly inFlightTripUpdates = new Map<string, Promise<CachedTripUpdatesFeed | null>>();

  private readonly maxStaticFeeds: number;

  constructor(
    store: InMemorySpatialStore,
    feeds: TransitFeedConfig[],
    options?: { maxStaticFeeds?: number },
  ) {
    this.store = store;
    this.maxStaticFeeds = options?.maxStaticFeeds ?? 4;
    this.registerFeeds(feeds);
  }

  registerFeeds(feeds: TransitFeedConfig[]): void {
    for (const f of feeds) {
      this.feedsById.set(f.id, f);
    }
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
    const feedId = vehicle.meta?.source || vehicleId.split(':')[0];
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

    const resolved = this.resolveGtfsRoute(vehicle, trail, staticIdx, tripUpdates);
    setBoundedLru(
      this.resolvedCache,
      vehicleId,
      { data: resolved, expiresAt: now + RESOLVED_TTL_MS },
      150,
    );
    return resolved;
  }

  async getStopArrivals(
    stopId: string,
    options?: { feedId?: string; lat?: number; lon?: number; name?: string },
  ): Promise<StopArrivalsResponse> {
    const now = Date.now();
    const candidateVehicles =
      options?.lat !== undefined && options?.lon !== undefined
        ? this.store.queryBBox(
            {
              minLat: options.lat - 0.25,
              maxLat: options.lat + 0.25,
              minLon: options.lon - 0.35,
              maxLon: options.lon + 0.35,
            },
            ['bus', 'tram', 'metro', 'train'],
            2500,
          )
        : [];

    const feedIds = new Set<string>();
    if (options?.feedId && this.feedsById.has(options.feedId)) {
      feedIds.add(options.feedId);
    }
    for (const v of candidateVehicles) {
      const src = v.meta?.source || v.id.split(':')[0];
      if (this.feedsById.has(src)) {
        feedIds.add(src);
      }
    }

    const vehiclesByTrip = new Map<string, VehicleRecord>();
    const vehiclesByRawId = new Map<string, VehicleRecord>();
    for (const v of candidateVehicles) {
      if (v.meta?.tripId) vehiclesByTrip.set(v.meta.tripId, v);
      if (v.meta?.vehicleRawId) vehiclesByRawId.set(v.meta.vehicleRawId, v);
    }

    let resolvedName = options?.name?.trim() || '';
    let resolvedLat = options?.lat;
    let resolvedLon = options?.lon;
    const arrivals: StopArrivalInfo[] = [];
    const seenKeys = new Set<string>();

    for (const feedId of feedIds) {
      const feedCfg = this.feedsById.get(feedId);
      if (!feedCfg) continue;

      const [staticIdx, tuFeed] = await Promise.all([
        this.loadStaticIndex(feedCfg),
        this.loadTripUpdates(feedCfg),
      ]);

      const staticStop = staticIdx?.stops.get(stopId);
      if (staticStop) {
        if (!resolvedName) resolvedName = staticStop.name;
        if (resolvedLat === undefined) resolvedLat = staticStop.lat;
        if (resolvedLon === undefined) resolvedLon = staticStop.lon;
      }

      if (tuFeed) {
        for (const [tripId, entry] of tuFeed.byTripId) {
          const match = entry.stopUpdates.find((stu) => stu.stopId === stopId);
          if (!match) continue;

          const liveVehicle = vehiclesByTrip.get(tripId);
          const dedupeKey = liveVehicle ? liveVehicle.id : `${feedId}:${tripId}`;
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);

          const tripMeta = staticIdx?.trips.get(tripId);
          const effectiveRouteId = entry.routeId || tripMeta?.routeId || liveVehicle?.meta?.routeId || '';
          const routeMeta = effectiveRouteId ? staticIdx?.routes.get(effectiveRouteId) : undefined;
          const line =
            routeMeta?.shortName ||
            liveVehicle?.meta?.routeId ||
            effectiveRouteId ||
            liveVehicle?.callsign ||
            '?';

          const realTimeMs = match.arrivalTimeMs;
          const effectiveDelay = match.delaySec ?? entry.delaySec;
          const scheduledTimeMs =
            realTimeMs !== undefined && typeof effectiveDelay === 'number'
              ? realTimeMs - effectiveDelay * 1000
              : undefined;

          arrivals.push({
            tripId,
            vehicleId: liveVehicle?.id,
            vehicleType: liveVehicle?.type ?? feedCfg.defaultType,
            line,
            destination: tripMeta?.headsign?.trim() || routeMeta?.longName || undefined,
            scheduledTimeMs,
            realTimeMs,
            delaySec: effectiveDelay,
            isPassed: realTimeMs !== undefined ? realTimeMs < now - 30_000 : false,
          });
        }
      }

      // Also include live vehicles currently reporting this exact stopId even if TripUpdates missed them
      for (const v of candidateVehicles) {
        if (v.meta?.stopId !== stopId) continue;
        if (seenKeys.has(v.id)) continue;
        seenKeys.add(v.id);
        const tripMeta = v.meta?.tripId ? staticIdx?.trips.get(v.meta.tripId) : undefined;
        const routeMeta = v.meta?.rawRouteId ? staticIdx?.routes.get(v.meta.rawRouteId) : undefined;
        arrivals.push({
          tripId: v.meta?.tripId,
          vehicleId: v.id,
          vehicleType: v.type,
          line: routeMeta?.shortName || v.meta?.routeId || v.callsign,
          destination: tripMeta?.headsign?.trim() || routeMeta?.longName || undefined,
          isPassed: false,
        });
      }
    }

    arrivals.sort((a, b) => {
      const aPassed = a.isPassed ? 1 : 0;
      const bPassed = b.isPassed ? 1 : 0;
      if (aPassed !== bPassed) return aPassed - bPassed;
      const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      return at - bt;
    });

    return {
      stopId,
      stopName: resolvedName || stopId,
      lat: resolvedLat,
      lon: resolvedLon,
      arrivals: arrivals.slice(0, 30),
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

  private resolveGtfsRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
    idx: CompactGtfsIndex,
    tuFeed: CachedTripUpdatesFeed | null,
  ): VehicleRouteDetails {
    const tripId = vehicle.meta?.tripId || '';
    const rawRouteId = vehicle.meta?.rawRouteId || vehicle.meta?.routeId || '';
    const dirId = vehicle.meta?.directionId ?? 0;

    const tripMeta =
      (tripId ? idx.trips.get(tripId) : undefined) ||
      (rawRouteId ? idx.routeFallbackTrips.get(`${rawRouteId}:${dirId}`) : undefined) ||
      (rawRouteId ? idx.routeFallbackTrips.get(rawRouteId) : undefined);

    const effectiveRouteId = tripMeta?.routeId || rawRouteId;
    const routeMeta = effectiveRouteId ? idx.routes.get(effectiveRouteId) : undefined;

    // Extract shape polyline
    const shape: Array<[number, number]> = [];
    if (tripMeta?.shapeId) {
      const flat = idx.shapes.get(tripMeta.shapeId);
      if (flat) {
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
      }
    }

    // Match live TripUpdate by tripId or raw vehicle ID
    const rawVid = vehicle.meta?.vehicleRawId || '';
    const tuEntry =
      (tripId && tuFeed?.byTripId.get(tripId)) ||
      (rawVid && tuFeed?.byVehicleId.get(rawVid)) ||
      undefined;

    const allStops: RouteStopInfo[] = [];
    const now = Date.now();

    if (tuEntry && tuEntry.stopUpdates.length > 0) {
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
          name: singleStop.name,
          lat: singleStop.lat,
          lon: singleStop.lon,
          sequence: vehicle.meta.stopSequence,
          isNext: true,
        });
      }
    }

    // Determine which stop is next along the trip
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
        // Geometric fallback: pick nearest stop (preferring the stop ahead when mid-segment)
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

    // If static shapes.txt was omitted by the operator, connect ordered stops as route line
    if (shape.length === 0 && allStops.length >= 2) {
      for (const s of allStops) {
        shape.push([s.lat, s.lon]);
      }
    }

    const nextStop = nextIdx >= 0 ? allStops[nextIdx] : undefined;
    const previousStops = nextIdx > 0 ? allStops.slice(0, nextIdx) : [];
    const upcomingStops = nextIdx >= 0 ? allStops.slice(nextIdx, nextIdx + 8) : [];
    const lastStop = allStops.length > 0 ? allStops[allStops.length - 1] : undefined;

    let destination = tripMeta?.headsign?.trim() || '';
    if (!destination && lastStop) {
      destination = lastStop.name;
    }
    if (!destination && routeMeta?.longName) {
      const parts = routeMeta.longName.split(/\s*[-–→/]\s*/).filter(Boolean);
      destination = parts.length > 1 ? parts[parts.length - 1] : routeMeta.longName;
    }

    const delaySec = nextStop?.delaySec ?? tuEntry?.delaySec;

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
      source: shape.length > 0 || allStops.length > 0 || Boolean(destination) ? 'gtfs' : 'trail',
    };
  }

  private async loadStaticIndex(feedCfg: TransitFeedConfig): Promise<CompactGtfsIndex | null> {
    if (!feedCfg.staticGtfsUrl) return null;

    const existing = this.staticCache.get(feedCfg.id);
    if (existing && Date.now() - existing.createdAt < STATIC_TTL_MS) {
      // Touch LRU order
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
            stopUpdates,
            delaySec: typeof tu.delay === 'number' ? tu.delay : undefined,
          };

          if (tu.trip?.tripId) {
            byTripId.set(tu.trip.tripId, entry);
          }
          if (tu.vehicle?.id) {
            byVehicleId.set(tu.vehicle.id, entry);
          }
        }

        const feedData: CachedTripUpdatesFeed = {
          byTripId,
          byVehicleId,
          fetchedAt: Date.now(),
        };
        setBoundedLru(this.tripUpdatesCache, feedCfg.id, feedData, 8);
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
