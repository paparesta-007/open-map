import { DEFAULT_TRANSIT_FEEDS, resolveFeedOperator, type TransitFeedConfig } from '../config/transitFeeds.js';
import { getFeedParser } from '../parsers/index.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { BoundingBox, VehicleRecord, VehicleType } from '../types.js';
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

const CONCURRENCY = Math.max(2, Number(process.env.TRANSIT_POLL_CONCURRENCY || 3));
const MAX_FEED_STOPS_CACHE = Math.max(2, Number(process.env.TRANSIT_STOPS_CACHE_MAX || 8));

export class TransitWorker {
  private readonly store: InMemorySpatialStore;
  private readonly feeds: TransitFeedConfig[];
  private readonly intervalMs: number;
  private readonly feedStopsCache = new Map<string, Map<string, { lat: number; lon: number }>>();
  private readonly loadingStops = new Map<string, Promise<Map<string, { lat: number; lon: number }>>>();
  private readonly consecutiveFailures = new Map<string, number>();
  private activeViewportsProvider?: () => BoundingBox[];
  private routeShortNameProvider?: (feedId: string, rawRouteId: string) => string | undefined;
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

  /**
   * Connects the worker to active client viewports so feeds outside any viewer's area
   * automatically back off on a production VM, cutting background CPU & bandwidth by ~70%.
   */
  setActiveViewportsProvider(provider: () => BoundingBox[]): void {
    this.activeViewportsProvider = provider;
  }

  /**
   * Resolves human-readable GTFS route_short_name for proxy.busone.app bus feeds
   * whose RT route_id carries internal prefixes/codes (e.g. `39:B42` -> `2`, `23:027AT` -> `27`).
   */
  setRouteShortNameProvider(
    provider: (feedId: string, rawRouteId: string) => string | undefined,
  ): void {
    this.routeShortNameProvider = provider;
  }

  private feedIntersectsAnyViewport(feed: TransitFeedConfig, viewports: BoundingBox[]): boolean {
    if (!feed.coverageBbox) return true;
    const fb = feed.coverageBbox;
    for (let i = 0; i < viewports.length; i++) {
      const vp = viewports[i];
      if (
        fb.maxLat >= vp.minLat &&
        fb.minLat <= vp.maxLat &&
        fb.maxLon >= vp.minLon &&
        fb.minLon <= vp.maxLon
      ) {
        return true;
      }
    }
    return false;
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
      const pollAllAlways = process.env.GTFS_POLL_ALL_FEEDS === 'true';
      const activeViewports =
        !pollAllAlways && this.activeViewportsProvider ? this.activeViewportsProvider() : null;

      const dueFeeds = this.feeds.filter((feed) => {
        const fails = this.consecutiveFailures.get(feed.id) ?? 0;
        if (fails >= 6) {
          // Repeatedly failing/503 feed -> ~5 min circuit-breaker backoff
          return this.pollCycle % 20 === 0;
        }
        if (fails >= 3) {
          // Degraded feed -> ~2 min backoff
          return this.pollCycle % 8 === 0;
        }
        if (activeViewports !== null && this.pollCycle > 1) {
          if (activeViewports.length === 0) {
            // Nobody connected to VM -> idle backoff (~120s)
            return this.pollCycle % 8 === 0;
          }
          if (!this.feedIntersectsAnyViewport(feed, activeViewports)) {
            // Feed outside every active client viewport -> slow background refresh (~90s)
            return this.pollCycle % 6 === 0;
          }
        }
        return true;
      });
      for (let i = 0; i < dueFeeds.length; i += CONCURRENCY) {
        const chunk = dueFeeds.slice(i, i + CONCURRENCY);
        await Promise.allSettled(chunk.map((feed) => this.pollFeed(feed)));
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    } finally {
      this.isPolling = false;
    }
  }

  private async getFeedStopsMap(
    feedCfg: TransitFeedConfig,
  ): Promise<Map<string, { lat: number; lon: number }>> {
    if (!feedCfg.staticGtfsUrl) return new Map();
    const key = feedCfg.staticGtfsUrl;
    const cached = this.feedStopsCache.get(key);
    if (cached) {
      this.feedStopsCache.delete(key);
      this.feedStopsCache.set(key, cached);
      return cached;
    }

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
        if (map.size > 0) {
          while (this.feedStopsCache.size >= MAX_FEED_STOPS_CACHE) {
            const oldestKey = this.feedStopsCache.keys().next().value;
            if (oldestKey === undefined) break;
            this.feedStopsCache.delete(oldestKey);
          }
          this.feedStopsCache.set(key, map);
        }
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
      const parser = getFeedParser(feedCfg);
      const entities = await parser.fetchAndParse(feedCfg, {
        getFeedStopsMap: (cfg) => this.getFeedStopsMap(cfg),
      });

      const now = Date.now();
      const batch: VehicleRecord[] = [];

      for (const entity of entities) {
        const { lat, lon, rawVehicleId, rawLabel, rawRouteId, tripId, directionId } = entity;

        const resolvedOperator = resolveFeedOperator(feedCfg, rawRouteId, tripId);
        const canUseShortName =
          Boolean(rawRouteId) &&
          feedCfg.defaultType === 'bus' &&
          feedCfg.id !== 'europa-flixbus' &&
          Boolean(this.routeShortNameProvider);
        const resolvedShortName = canUseShortName
          ? this.routeShortNameProvider!(feedCfg.id, rawRouteId)
          : undefined;
        const classifyRouteInput = resolvedShortName || rawRouteId;

        const classified = feedCfg.classify
          ? feedCfg.classify(classifyRouteInput, rawLabel)
          : {
              type: feedCfg.defaultType,
              cleanRoute: classifyRouteInput || undefined,
              callsign: classifyRouteInput ? `Linea ${classifyRouteInput}` : rawLabel || rawVehicleId,
            };
        const resolvedCallsign =
          feedCfg.agencyByRoutePrefix &&
          resolvedOperator !== feedCfg.operator &&
          classified.cleanRoute
            ? `${resolvedOperator} ${classified.cleanRoute}`
            : classified.callsign;

        const id = `${feedCfg.id}:${rawVehicleId}`;
        const prev = this.store.get(id);

        let speed =
          typeof entity.speed === 'number' && entity.speed > 0
            ? entity.speed
            : entity.resolvedFromStop
              ? 12
              : 0;
        const reportedBearing =
          typeof entity.bearing === 'number' && entity.bearing > 0 ? entity.bearing : undefined;
        let heading = reportedBearing ?? prev?.heading ?? 0;

        if (entity.resolvedFromStop && entity.nextStopCoord) {
          heading = computeBearingDegrees(
            lat,
            lon,
            entity.nextStopCoord.lat,
            entity.nextStopCoord.lon,
          );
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
            } else if (distM <= 2 && typeof entity.speed !== 'number' && !entity.resolvedFromStop) {
              speed = 0;
              // Keep previous heading while stopped at traffic light/station
              heading = prev.heading;
            }
          }
        }

        const isLongDistanceBus =
          classified.type === 'bus' &&
          (speed >= 19 ||
            /flixbus|itabus|marinobus|eurolines|blablabus|blablacar|regiojet|alsa|ouibus|megabus|sindbad|intercity/i.test(
              `${feedCfg.operator} ${feedCfg.id} ${feedCfg.city}`,
            ));

        batch.push({
          id,
          type: classified.type,
          callsign: resolvedCallsign,
          lat,
          lon,
          altitude: 0,
          speed,
          heading,
          updatedAt: now,
          meta: {
            operator: resolvedOperator,
            city: feedCfg.city,
            routeId: classified.cleanRoute,
            rawRouteId: rawRouteId || undefined,
            tripId,
            directionId,
            vehicleRawId: rawVehicleId,
            stopId: entity.stopId,
            stopSequence: entity.stopSequence,
            currentStatus: entity.currentStatus,
            ...(isLongDistanceBus ? { isLongDistance: true } : {}),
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
