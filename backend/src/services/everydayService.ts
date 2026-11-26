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
      this.poiIndex.set(item.id, item);
      if (this.poiIndex.size > 4000) {
        const oldest = this.poiIndex.keys().next().value;
        if (oldest !== undefined) this.poiIndex.delete(oldest);
      }
    }
  }

  getById(id: string): EverydayPoiRecord | undefined {
    return this.poiIndex.get(id);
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
    const perLayerCap = options?.maxPerLayer ?? Math.max(60, Math.min(120, Math.ceil(totalCap / requested.length) + 20));
    const subfilter = options?.essentialsSubfilter ?? 'all';

    const counts: Partial<Record<EverydayLayerKey, number>> = {};
    const buckets: EverydayPoiRecord[][] = [];
    let ztlZones: ZtlZonePolygon[] = [];

    const tasks = requested.map(async (layer) => {
      try {
        if (layer === 'ev') {
          const items = await withTimeout(
            this.ev.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
          counts.ev = items.length;
          buckets.push(items);
        } else if (layer === 'air') {
          const items = await withTimeout(
            this.airWeather.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
          counts.air = items.length;
          buckets.push(items);
        } else if (layer === 'traffic') {
          const res = await withTimeout(
            this.trafficZtl.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            { items: [], ztlZones: [] },
          );
          counts.traffic = res.items.length;
          buckets.push(res.items);
          ztlZones = res.ztlZones;
        } else if (layer === 'locker') {
          const items = await withTimeout(
            this.locker.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
          counts.locker = items.length;
          buckets.push(items);
        } else if (layer === 'alerts') {
          const items = await withTimeout(
            this.alerts.getInBounds(bounds, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
          counts.alerts = items.length;
          buckets.push(items);
        } else if (layer === 'essentials') {
          const items = await withTimeout(
            this.essentials.getInBounds(bounds, subfilter, perLayerCap),
            LAYER_DEADLINE_MS,
            [],
          );
          counts.essentials = items.length;
          buckets.push(items);
        }
      } catch {
        counts[layer] = 0;
      }
    });

    await Promise.all(tasks);

    const interleaved = interleaveRoundRobin(buckets, totalCap * 2);
    const deduped = dedupePois(interleaved).slice(0, totalCap);
    this.rememberPois(deduped);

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
