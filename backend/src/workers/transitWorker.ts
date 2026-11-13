import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { DEFAULT_TRANSIT_FEEDS, type TransitFeedConfig } from '../config/transitFeeds.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type { VehicleRecord, VehicleType } from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';

const MAX_SPEED_BY_TYPE: Record<VehicleType, number> = {
  aircraft: 340,
  train: 90,
  metro: 28,
  tram: 22,
  bus: 34,
  ship: 25,
};

const CONCURRENCY = 4;

export class TransitWorker {
  private readonly store: InMemorySpatialStore;
  private readonly feeds: TransitFeedConfig[];
  private readonly intervalMs: number;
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

    try {
      for (let i = 0; i < this.feeds.length; i += CONCURRENCY) {
        const chunk = this.feeds.slice(i, i + CONCURRENCY);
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

  private async pollFeed(feedCfg: TransitFeedConfig): Promise<void> {
    try {
      const buffer = await this.fetchFeedBuffer(feedCfg);
      const feed = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(
        new Uint8Array(buffer),
      );

      const now = Date.now();
      const batch: VehicleRecord[] = [];

      for (const entity of feed.entity) {
        const vp = entity.vehicle;
        const pos = vp?.position;
        if (!vp || !pos) continue;
        if (typeof pos.latitude !== 'number' || typeof pos.longitude !== 'number') continue;
        if (Math.abs(pos.latitude) > 90 || Math.abs(pos.longitude) > 180) continue;
        if (pos.latitude === 0 && pos.longitude === 0) continue;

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

        let speed = typeof pos.speed === 'number' && pos.speed > 0 ? pos.speed : 0;
        const reportedBearing =
          typeof pos.bearing === 'number' && pos.bearing > 0 ? pos.bearing : undefined;
        let heading = reportedBearing ?? prev?.heading ?? 0;

        if (prev) {
          const dtSec = (now - prev.updatedAt) / 1000;
          const distM = haversineDistanceMeters(prev.lat, prev.lon, pos.latitude, pos.longitude);
          if (dtSec >= 4 && dtSec <= 90) {
            if (distM > 4) {
              if (speed <= 0.1) {
                speed = Math.min(MAX_SPEED_BY_TYPE[classified.type], distM / dtSec);
              }
              if (reportedBearing === undefined) {
                heading = computeBearingDegrees(prev.lat, prev.lon, pos.latitude, pos.longitude);
              }
            } else if (distM <= 2 && typeof pos.speed !== 'number') {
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
          lat: pos.latitude,
          lon: pos.longitude,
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
              typeof vp.currentStopSequence === 'number' ? vp.currentStopSequence : undefined,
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
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[TransitWorker] Feed ${feedCfg.id} non raggiungibile: ${msg}`);
    }
  }
}
