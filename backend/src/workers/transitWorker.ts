import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { DEFAULT_TRANSIT_FEEDS, type TransitFeedConfig } from '../config/transitFeeds.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { VehicleRecord, VehicleType } from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';
import { forEachCsvRow } from '../utils/gtfsParser.js';
import { fetchSelectiveZipEntries } from '../utils/zipSelectiveExtractor.js';

const MAX_SPEED_BY_TYPE: Record<VehicleType, number> = {
  aircraft: 340,
  train: 90,
  metro: 28,
  tram: 22,
  bus: 34,
  ship: 25,
};

const CONCURRENCY = 6;

export class TransitWorker {
  private readonly store: InMemorySpatialStore;
  private readonly feeds: TransitFeedConfig[];
  private readonly intervalMs: number;
  private readonly feedStopsCache = new Map<string, Map<string, { lat: number; lon: number }>>();
  private readonly loadingStops = new Map<string, Promise<Map<string, { lat: number; lon: number }>>>();
  private readonly consecutiveFailures = new Map<string, number>();
  private pollCycle = 0;
  private timer?: NodeJS.Timeout;
  private isPolling = false;

  constructor(store: InMemorySpatialStore, feedsOverride?: TransitFeedConfig[]) {
    this.store = store;
    this.intervalMs = Math.max(8000, Number(process.env.GTFS_POLL_INTERVAL_MS || 15000));

    if (feedsOverride) {
      this.feeds = [...feedsOverride];
      return;
    }

    const useDefaults = process.env.ENABLE_DEFAULT_TRANSIT_FEEDS !== 'false';
    const baseFeeds: TransitFeedConfig[] = useDefaults ? [...DEFAULT_TRANSIT_FEEDS] : [];

    let customHeaders: Record<string, string> = {};
    if (process.env.GTFS_RT_HEADERS?.trim()) {
      try {
        customHeaders = JSON.parse(process.env.GTFS_RT_HEADERS) as Record<string, string>;
      } catch {
        console.warn('[TransitWorker] GTFS_RT_HEADERS non valido.');
      }
    }

    const extraUrls = (process.env.GTFS_RT_URL || '')
      .split(',')
      .map((u) => u.trim())
      .filter(Boolean);

    const knownUrls = new Set(baseFeeds.map((f) => f.url));
    extraUrls.forEach((url, idx) => {
      if (knownUrls.has(url)) return;
      baseFeeds.push({
        id: `custom-${idx}`,
        operator: 'Feed Custom GTFS-RT',
        city: 'Custom',
        url,
        headers: customHeaders,
        defaultType: 'bus',
      });
    });

    this.feeds = baseFeeds;
  }

  getActiveFeedCount(): number {
    return this.feeds.length;
  }

  getFeeds(): TransitFeedConfig[] {
    return this.feeds;
  }

  start(): void {
    if (this.feeds.length === 0) {
      console.log('[TransitWorker] Nessun feed GTFS-RT configurato.');
      return;
    }

    const cities = [...new Set(this.feeds.map((f) => f.city))].join(', ');
    console.log(
      `[TransitWorker] Avviato con ${this.feeds.length} feed (${cities}) ogni ${this.intervalMs}ms`,
    );

    void this.pollAll();
    this.timer = setInterval(() => {
      void this.pollAll();
    }, this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async pollAll(): Promise<void> {
    if (this.isPolling) return;
    this.isPolling = true;
    this.pollCycle++;

    try {
      const dueFeeds = this.feeds.filter((feed) => {
        const fails = this.consecutiveFailures.get(feed.id) ?? 0;
        if (fails >= 3) {
          return this.pollCycle % 4 === 0;
        }
        return true;
      });
      for (let i = 0; i < dueFeeds.length; i += CONCURRENCY) {
        const chunk = dueFeeds.slice(i, i + CONCURRENCY);
        await Promise.allSettled(chunk.map((feed) => this.pollFeed(feed)));
      }
    } finally {
      this.isPolling = false;
    }
  }

  private async fetchFeedBuffer(feedCfg: TransitFeedConfig): Promise<ArrayBuffer> {
    const urls = feedCfg.fallbackUrl ? [feedCfg.url, feedCfg.fallbackUrl] : [feedCfg.url];
    let lastErr: unknown;

    for (const targetUrl of urls) {
      try {
        const res = await fetch(targetUrl, {
          headers: {
            Accept: 'application/x-protobuf, application/octet-stream',
            'User-Agent': 'GlobalTransit3D/1.0',
            ...(feedCfg.headers ?? {}),
          },
          signal: AbortSignal.timeout(14000),
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        return await res.arrayBuffer();
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
  }

  private async getFeedStopsMap(
    feedCfg: TransitFeedConfig,
  ): Promise<Map<string, { lat: number; lon: number }>> {
    if (!feedCfg.staticGtfsUrl) return new Map();
    const key = feedCfg.staticGtfsUrl;
    const cached = this.feedStopsCache.get(key);
    if (cached) return cached;

    const inflight = this.loadingStops.get(key);
    if (inflight) return inflight;

    const promise = (async () => {
      try {
        const files = await fetchSelectiveZipEntries(
          key,
          ['stops.txt'],
          feedCfg.headers ?? {},
          18_000,
        );
        const map = new Map<string, { lat: number; lon: number }>();
        forEachCsvRow(files.get('stops.txt'), (h, row) => {
          const idIdx = h.get('stop_id');
          const latIdx = h.get('stop_lat');
          const lonIdx = h.get('stop_lon');
          if (idIdx === undefined || latIdx === undefined || lonIdx === undefined) return;
          const id = (row[idIdx] || '').trim();
          const lat = Number(row[latIdx]);
          const lon = Number(row[lonIdx]);
          if (id && Number.isFinite(lat) && Number.isFinite(lon)) {
            map.set(id, { lat, lon });
          }
        });
        if (map.size > 0) this.feedStopsCache.set(key, map);
        return map;
      } catch {
        return new Map<string, { lat: number; lon: number }>();
      } finally {
        this.loadingStops.delete(key);
      }
    })();

    this.loadingStops.set(key, promise);
    return promise;
  }

  private async pollFeed(feedCfg: TransitFeedConfig): Promise<void> {
    try {
      const buffer = await this.fetchFeedBuffer(feedCfg);
      const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(
        new Uint8Array(buffer),
      );

      // Collect next stops from TripUpdates in the same feed (used when VehiclePosition omits GPS lat/lon, e.g. NYC MTA Subway)
      const nextStopsByTrip = new Map<string, string[]>();
      let needsStopLookup = false;
      for (const entity of feed.entity) {
        if (entity.tripUpdate?.trip?.tripId && entity.tripUpdate.stopTimeUpdate?.length) {
          nextStopsByTrip.set(
            entity.tripUpdate.trip.tripId,
            entity.tripUpdate.stopTimeUpdate
              .map((s) => s.stopId || '')
              .filter(Boolean),
          );
        }
        if (entity.vehicle && !entity.vehicle.position && entity.vehicle.stopId) {
          needsStopLookup = true;
        }
      }

      const stopCoords = needsStopLookup ? await this.getFeedStopsMap(feedCfg) : null;
      const now = Date.now();
      const batch: VehicleRecord[] = [];

      for (const entity of feed.entity) {
        const vp = entity.vehicle;
        if (!vp) continue;

        let lat = vp.position?.latitude;
        let lon = vp.position?.longitude;
        let resolvedFromStop = false;

        if (
          (typeof lat !== 'number' || typeof lon !== 'number' || (lat === 0 && lon === 0)) &&
          vp.stopId &&
          stopCoords
        ) {
          const st = stopCoords.get(vp.stopId);
          if (st) {
            lat = st.lat;
            lon = st.lon;
            resolvedFromStop = true;
          }
        }

        if (typeof lat !== 'number' || typeof lon !== 'number') continue;
        if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
        if (lat === 0 && lon === 0) continue;

        const rawVehicleId = String(vp.vehicle?.id || entity.id || batch.length);
        const rawLabel = (vp.vehicle?.label || '').trim();
        const rawRoute = (vp.trip?.routeId || '').trim();
        const tripId = vp.trip?.tripId || undefined;
        const directionId =
          typeof vp.trip?.directionId === 'number' ? vp.trip.directionId : undefined;

        const classified = feedCfg.classify
          ? feedCfg.classify(rawRoute, rawLabel)
          : {
              type: feedCfg.defaultType,
              cleanRoute: rawRoute || undefined,
              callsign: rawRoute ? `Linea ${rawRoute}` : rawLabel || rawVehicleId,
            };

        const id = `${feedCfg.id}:${rawVehicleId}`;
        const prev = this.store.get(id);

        let speed =
          typeof vp.position?.speed === 'number' && vp.position.speed > 0
            ? vp.position.speed
            : resolvedFromStop
              ? 12
              : 0;
        const reportedBearing =
          typeof vp.position?.bearing === 'number' && vp.position.bearing > 0
            ? vp.position.bearing
            : undefined;
        let heading = reportedBearing ?? prev?.heading ?? 0;

        if (resolvedFromStop && tripId && stopCoords && vp.stopId) {
          const tripStops = nextStopsByTrip.get(tripId);
          if (tripStops && tripStops.length >= 2) {
            const idx = tripStops.indexOf(vp.stopId);
            const nextId = idx >= 0 && idx + 1 < tripStops.length ? tripStops[idx + 1] : tripStops[1];
            const nextCoord = nextId ? stopCoords.get(nextId) : undefined;
            if (nextCoord) {
              heading = computeBearingDegrees(lat, lon, nextCoord.lat, nextCoord.lon);
            }
          }
        }

        if (prev) {
          const dtSec = (now - prev.updatedAt) / 1000;
          const distM = haversineDistanceMeters(prev.lat, prev.lon, lat, lon);
          if (dtSec >= 4 && dtSec <= 90) {
            if (distM > 4) {
              if (speed <= 0.1) {
                speed = Math.min(MAX_SPEED_BY_TYPE[classified.type], distM / dtSec);
              }
              if (reportedBearing === undefined) {
                heading = computeBearingDegrees(prev.lat, prev.lon, lat, lon);
              }
            } else if (distM <= 2 && typeof vp.position?.speed !== 'number' && !resolvedFromStop) {
              speed = 0;
              // Keep previous heading while stopped at traffic light/station
              heading = prev.heading;
            }
          }
        }

        batch.push({
          id,
          type: classified.type,
          callsign: classified.callsign,
          lat,
          lon,
          altitude: 0,
          speed,
          heading,
          updatedAt: now,
          meta: {
            operator: feedCfg.operator,
            city: feedCfg.city,
            routeId: classified.cleanRoute,
            rawRouteId: rawRoute || undefined,
            tripId,
            directionId,
            vehicleRawId: rawVehicleId,
            stopId: vp.stopId || undefined,
            stopSequence:
              typeof vp.currentStopSequence === 'number' && vp.currentStopSequence > 0
                ? vp.currentStopSequence
                : undefined,
            currentStatus:
              vp.currentStatus !== undefined && vp.currentStatus !== null
                ? String(vp.currentStatus)
                : undefined,
            source: feedCfg.id,
          },
        });
      }

      if (batch.length > 0) {
        this.store.upsertBatch(batch);
      }
      this.consecutiveFailures.delete(feedCfg.id);
    } catch (err) {
      const fails = (this.consecutiveFailures.get(feedCfg.id) ?? 0) + 1;
      this.consecutiveFailures.set(feedCfg.id, fails);
      if (fails <= 2 || fails % 5 === 0) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[TransitWorker] Feed ${feedCfg.id} non raggiungibile: ${msg}`);
      }
    }
  }
}
