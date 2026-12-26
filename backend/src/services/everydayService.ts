import type {
  BoundingBox,
  EnvironmentPointSummary,
  EverydayEssentialsSubfilter,
  EverydayLayerKey,
  EverydayOverlayResponse,
  EverydayPoiRecord,
  ZtlZonePolygon,
} from '../types.js';
import { AirQualityWeatherService } from './airQualityWeatherService.js';
import { AlertsService } from './alertsService.js';
import { EssentialsService } from './essentialsService.js';
import { dedupePois, interleaveRoundRobin, withTimeout } from './everydayPoiUtils.js';
import { EvChargerService } from './evChargerService.js';
import { LockerService } from './lockerService.js';
import { TrafficZtlService } from './trafficZtlService.js';

const ALL_LAYERS: EverydayLayerKey[] = [
  'ev',
  'air',
  'traffic',
  'locker',
  'alerts',
  'essentials',
];

const LAYER_DEADLINE_MS = 8_000;

/**
 * Unified coordinator for all everyday open-data layers and point environment lookups.
 */
export class EverydayService {
  readonly ev = new EvChargerService();
  readonly airWeather = new AirQualityWeatherService();
  readonly trafficZtl = new TrafficZtlService();
  readonly locker = new LockerService();
  readonly alerts = new AlertsService();
  readonly essentials = new EssentialsService();

  private readonly poiIndex = new Map<string, EverydayPoiRecord>();

  private rememberPois(items: EverydayPoiRecord[]): void {
    for (const item of items) {
      if (this.poiIndex.has(item.id)) {
        this.poiIndex.delete(item.id);
      } else if (this.poiIndex.size >= 4000) {
        const oldest = this.poiIndex.keys().next().value;
        if (oldest !== undefined) this.poiIndex.delete(oldest);
      }
      this.poiIndex.set(item.id, item);
    }
  }

  getById(id: string): EverydayPoiRecord | undefined {
    const hit = this.poiIndex.get(id);
    if (!hit) return undefined;
    this.poiIndex.delete(id);
    this.poiIndex.set(id, hit);
    return hit;
  }

  async getInBounds(
    bounds: BoundingBox,
    layers: EverydayLayerKey[],
    options?: {
      essentialsSubfilter?: EverydayEssentialsSubfilter;
      maxPerLayer?: number;
      maxTotal?: number;
    },
  ): Promise<EverydayOverlayResponse> {
    const requested = Array.from(new Set(layers.filter((l) => ALL_LAYERS.includes(l))));
    if (requested.length === 0) {
      return { total: 0, counts: {}, items: [], ztlZones: [] };
    }

    const totalCap = options?.maxTotal ?? 320;
    const perLayerCap =
      options?.maxPerLayer ??
      Math.max(15, Math.min(120, Math.ceil(totalCap / requested.length) + 12));
    const subfilter = options?.essentialsSubfilter ?? 'all';

    const buckets: EverydayPoiRecord[][] = new Array(requested.length).fill([]);
    let ztlZones: ZtlZonePolygon[] = [];

    const tasks = requested.map(async (layer, idx) => {
      try {
        if (layer === 'ev') {
          buckets[idx] = await withTimeout(
            this.ev.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
        } else if (layer === 'air') {
          buckets[idx] = await withTimeout(
            this.airWeather.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
        } else if (layer === 'traffic') {
          const res = await withTimeout(
            this.trafficZtl.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            { items: [], ztlZones: [] },
          );
          buckets[idx] = res.items;
          ztlZones = res.ztlZones;
        } else if (layer === 'locker') {
          buckets[idx] = await withTimeout(
            this.locker.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
        } else if (layer === 'alerts') {
          buckets[idx] = await withTimeout(
            this.alerts.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
        } else if (layer === 'essentials') {
          buckets[idx] = await withTimeout(
            this.essentials.getInBounds(bounds, subfilter, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
        }
      } catch {
        buckets[idx] = [];
      }
    });

    await Promise.all(tasks);

    const interleaved = interleaveRoundRobin(buckets, totalCap * 2);
    const deduped = dedupePois(interleaved).slice(0, totalCap);
    this.rememberPois(deduped);

    // Compute counts post-dedup and post-slice so sum(counts) === total
    const counts: Partial<Record<EverydayLayerKey, number>> = {};
    for (const layer of requested) counts[layer] = 0;
    for (const item of deduped) {
      counts[item.layer] = (counts[item.layer] ?? 0) + 1;
    }

    return {
      total: deduped.length,
      counts,
      items: deduped,
      ztlZones,
    };
  }

  async getEnvironmentPoint(lat: number, lon: number): Promise<EnvironmentPointSummary> {
    return this.airWeather.getPointSummary(lat, lon);
  }
}
