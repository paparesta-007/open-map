import type { BoundingBox, EverydayPoiRecord, ZtlZonePolygon } from '../types.js';
import { filterItemsInBounds, parseXmlAttributes } from './everydayPoiUtils.js';

const FIVE_T_TRAFFIC_URL = 'https://opendata.5t.torino.it/get_fdt';
const FIVE_T_ZTL_URL = 'https://opendata.5t.torino.it/get_access_control';
const TRAFFIC_CACHE_TTL_MS = 90_000;
const ZTL_CACHE_TTL_MS = 30 * 60_000;

/**
 * Parse 5T Torino XML `get_fdt` traffic sensors into EverydayPoiRecord markers.
 */
export function parse5tTrafficXml(xml: string): EverydayPoiRecord[] {
  const items: EverydayPoiRecord[] = [];
  const genMatch = /generation_time="([^"]+)"/.exec(xml);
  const generatedAt = genMatch?.[1];

  const fdtRegex = /<FDT_data\b([^>]*)>([\s\S]*?)<\/FDT_data>/g;
  let match: RegExpExecArray | null;
  while ((match = fdtRegex.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const inner = match[2];
    const lat = Number.parseFloat(attrs.lat || '');
    const lon = Number.parseFloat(attrs.lng || '');
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;

    const sfMatch = /<speedflow\b([^>]*)\/?>/.exec(inner);
    const sfAttrs = sfMatch ? parseXmlAttributes(sfMatch[1]) : {};
    const speed = Number.parseFloat(sfAttrs.speed || '0');
    const flow = Number.parseFloat(sfAttrs.flow || '0');
    if (speed <= 0 && flow <= 0) continue;

    const road = attrs.Road_name || 'Sensore Traffico 5T';
    const dir = attrs.direction === 'positive' ? 'Dir. +' : attrs.direction === 'negative' ? 'Dir. -' : '';
    const status: 'ok' | 'warn' | 'critical' =
      (speed === 0 && flow > 0) || (speed > 0 && speed < 18)
        ? 'critical'
        : speed > 0 && speed < 32
          ? 'warn'
          : 'ok';

    items.push({
      id: `traffic:5t:${attrs.lcd1 || `${lat.toFixed(5)}:${lon.toFixed(5)}`}`,
      layer: 'traffic',
      category: 'traffic',
      title: road,
      subtitle: `${dir ? `${dir} · ` : ''}Flusso ${Math.round(flow)} veic/h`,
      lat,
      lon,
      source: '5T Torino Open Data',
      status,
      badge: speed > 0 ? `${Math.round(speed)} km/h` : `${Math.round(flow)} v/h`,
      updatedAt: generatedAt,
      metrics: {
        speedKmh: speed > 0 ? Math.round(speed) : null,
        flowVehPerHour: Math.round(flow),
        accuracy: attrs.accuracy ?? null,
      },
    });
  }
  return items;
}

/**
 * Parse 5T Torino XML `get_access_control` ZTL polylines into closed GeoJSON polygons.
 */
export function parse5tZtlXml(xml: string): ZtlZonePolygon[] {
  const zones: ZtlZonePolygon[] = [];
  const ztlRegex = /<ztl\b([^>]*)>([\s\S]*?)<\/ztl>/g;
  let match: RegExpExecArray | null;
  while ((match = ztlRegex.exec(xml)) !== null) {
    const attrs = parseXmlAttributes(match[1]);
    const body = match[2];
    const ring: number[][] = [];
    const ptRegex = /<point\b([^>]*)\/?>/g;
    let ptMatch: RegExpExecArray | null;
    while ((ptMatch = ptRegex.exec(body)) !== null) {
      const pAttrs = parseXmlAttributes(ptMatch[1]);
      const lat = Number.parseFloat(pAttrs.lat || '');
      const lon = Number.parseFloat(pAttrs.lng || '');
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        ring.push([lon, lat]);
      }
    }
    if (ring.length < 3) continue;
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }

    zones.push({
      id: `ztl:5t:${attrs.id || attrs.name || zones.length}`,
      name: attrs.name || `ZTL #${attrs.id || zones.length + 1}`,
      city: 'Torino',
      source: '5T Torino Open Data',
      statusLabel: 'Area ZTL monitorata',
      scheduleText: 'Verifica varchi attivi e fascia oraria locale prima dell’accesso.',
      geometry: {
        type: 'Polygon',
        coordinates: [ring],
      },
    });
  }
  return zones;
}

/**
 * Provides real-time traffic flow sensors & ZTL polygon boundaries from open municipal feeds (zero API keys).
 */
export class TrafficZtlService {
  private trafficCache: EverydayPoiRecord[] = [];
  private trafficFetchedAt = 0;
  private trafficPending: Promise<EverydayPoiRecord[]> | null = null;

  private ztlCache: ZtlZonePolygon[] = [];
  private ztlFetchedAt = 0;
  private ztlPending: Promise<ZtlZonePolygon[]> | null = null;

  private async ensureTrafficLoaded(): Promise<EverydayPoiRecord[]> {
    if (Date.now() - this.trafficFetchedAt < TRAFFIC_CACHE_TTL_MS && this.trafficCache.length > 0) {
      return this.trafficCache;
    }
    if (this.trafficPending) return this.trafficPending;

    this.trafficPending = (async () => {
      try {
        const res = await fetch(FIVE_T_TRAFFIC_URL, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) return this.trafficCache;
        const xml = await res.text();
        const parsed = parse5tTrafficXml(xml);
        if (parsed.length > 0) {
          this.trafficCache = parsed;
          this.trafficFetchedAt = Date.now();
        }
      } catch {
        // Keep stale cache
      } finally {
        this.trafficPending = null;
      }
      return this.trafficCache;
    })();

    return this.trafficPending;
  }

  private async ensureZtlLoaded(): Promise<ZtlZonePolygon[]> {
    if (Date.now() - this.ztlFetchedAt < ZTL_CACHE_TTL_MS && this.ztlCache.length > 0) {
      return this.ztlCache;
    }
    if (this.ztlPending) return this.ztlPending;

    this.ztlPending = (async () => {
      try {
        const res = await fetch(FIVE_T_ZTL_URL, { signal: AbortSignal.timeout(8000) });
        if (!res.ok) return this.ztlCache;
        const xml = await res.text();
        const parsed = parse5tZtlXml(xml);
        if (parsed.length > 0) {
          this.ztlCache = parsed;
          this.ztlFetchedAt = Date.now();
        }
      } catch {
        // Keep stale cache
      } finally {
        this.ztlPending = null;
      }
      return this.ztlCache;
    })();

    return this.ztlPending;
  }

  async getInBounds(
    bounds: BoundingBox,
    limit = 140,
  ): Promise<{ items: EverydayPoiRecord[]; ztlZones: ZtlZonePolygon[] }> {
    // 5T Torino only covers the Torino metro area — skip downloads for out-of-region viewports
    const intersectsTorino =
      bounds.maxLat >= 44.75 &&
      bounds.minLat <= 45.4 &&
      bounds.maxLon >= 7.3 &&
      bounds.minLon <= 8.05;
    if (!intersectsTorino) {
      return { items: [], ztlZones: [] };
    }
    const [trafficAll, ztlAll] = await Promise.all([
      this.ensureTrafficLoaded(),
      this.ensureZtlLoaded(),
    ]);
    const items = filterItemsInBounds(trafficAll, bounds, limit);
    const ztlZones = ztlAll.filter((z) => {
      const ring = z.geometry.type === 'Polygon' ? (z.geometry.coordinates as number[][][])[0] : [];
      return ring.some(([lon, lat]) => lat >= bounds.minLat - 0.1 && lat <= bounds.maxLat + 0.1 && lon >= bounds.minLon - 0.1 && lon <= bounds.maxLon + 0.1);
    });
    return { items, ztlZones };
  }
}
