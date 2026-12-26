import type { BoundingBox, EverydayPoiRecord } from '../types.js';
import { dedupePois, filterItemsInBounds } from './everydayPoiUtils.js';

interface EarthquakeFeature {
  id?: string | number;
  properties?: {
    eventId?: number;
    mag?: number;
    place?: string;
    title?: string;
    time?: string | number;
    magType?: string;
  };
  geometry?: {
    coordinates?: [number, number, number?];
  };
}

interface EonetEventRaw {
  id?: string;
  title?: string;
  link?: string;
  categories?: Array<{ title?: string }>;
  geometry?: Array<{ date?: string; type?: string; coordinates?: unknown }>;
}

interface GdacsFeatureRaw {
  properties?: {
    eventtype?: string;
    eventid?: number;
    name?: string;
    htmldescription?: string;
    alertlevel?: string;
    country?: string;
    datemodified?: string;
    url?: { report?: string };
    severitydata?: { severitytext?: string };
  };
  geometry?: {
    type?: string;
    coordinates?: [number, number];
  };
}

const USGS_URL =
  'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/2.5_day.geojson';
const EONET_URL = 'https://eonet.gsfc.nasa.gov/api/v3/events?status=open&limit=50';
const GDACS_URL =
  'https://www.gdacs.org/gdacsapi/api/events/geteventlist/SEARCH?eventlist=EQ,FL,TC,VO,WF,DR&limit=40';
const ALERTS_CACHE_TTL_MS = 120_000;

function buildIngv7dUrl(): string {
  const start = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 19);
  return `https://webservices.ingv.it/fdsnws/event/1/query?starttime=${start}&minmagnitude=1.5&limit=100&format=geojson`;
}

/**
 * Parse INGV or USGS earthquake GeoJSON features into EverydayPoiRecord alerts.
 */
export function parseEarthquakeFeatures(
  features: EarthquakeFeature[],
  origin: 'INGV' | 'USGS',
): EverydayPoiRecord[] {
  const out: EverydayPoiRecord[] = [];
  for (const f of features) {
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const [lon, lat, depth] = coords;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const mag = typeof f.properties?.mag === 'number' ? f.properties.mag : null;
    const place = f.properties?.place || f.properties?.title || 'Evento sismico';
    const rawTime = f.properties?.time;
    const updatedAt =
      typeof rawTime === 'number'
        ? new Date(rawTime).toISOString()
        : typeof rawTime === 'string'
          ? rawTime
          : undefined;
    const evId = f.properties?.eventId ?? f.id ?? `${lat.toFixed(3)}:${lon.toFixed(3)}`;

    out.push({
      id: `alert:${origin.toLowerCase()}:${evId}`,
      layer: 'alerts',
      category: 'alert',
      title: `Sisma M${mag !== null ? mag.toFixed(1) : '?'} · ${place}`,
      subtitle: `${origin}${typeof depth === 'number' ? ` · Prof. ${depth.toFixed(0)} km` : ''}`,
      lat,
      lon,
      source: origin === 'INGV' ? 'INGV (CC BY 4.0)' : 'USGS Earthquake Feed',
      status: mag !== null && mag >= 4.0 ? 'critical' : mag !== null && mag >= 3.0 ? 'warn' : 'neutral',
      badge: mag !== null ? `M${mag.toFixed(1)}` : 'Sisma',
      updatedAt,
      metrics: {
        magnitude: mag,
        depthKm: typeof depth === 'number' ? Number(depth.toFixed(1)) : null,
        kind: 'earthquake',
      },
    });
  }
  return out;
}

/**
 * Parse NASA EONET natural hazard open events into EverydayPoiRecord items.
 */
export function parseEonetEvents(events: EonetEventRaw[]): EverydayPoiRecord[] {
  const out: EverydayPoiRecord[] = [];
  for (const ev of events) {
    const latest = ev.geometry?.[ev.geometry.length - 1];
    if (!latest || latest.type !== 'Point' || !Array.isArray(latest.coordinates)) continue;
    const [lon, lat] = latest.coordinates as [number, number];
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const catTitle = ev.categories?.[0]?.title || 'Evento naturale';
    out.push({
      id: `alert:eonet:${ev.id || ev.title}`,
      layer: 'alerts',
      category: 'alert',
      title: ev.title || catTitle,
      subtitle: `NASA EONET · ${catTitle}`,
      lat,
      lon,
      source: 'NASA EONET Open API',
      status: 'warn',
      badge: catTitle.slice(0, 12),
      updatedAt: latest.date,
      url: ev.link,
      metrics: {
        kind: 'natural_event',
        category: catTitle,
      },
    });
  }
  return out;
}

/**
 * Parse GDACS emergency GeoJSON features into EverydayPoiRecord items.
 */
export function parseGdacsFeatures(features: GdacsFeatureRaw[]): EverydayPoiRecord[] {
  const out: EverydayPoiRecord[] = [];
  for (const f of features) {
    const coords = f.geometry?.coordinates;
    if (!coords || coords.length < 2) continue;
    const [lon, lat] = coords;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const p = f.properties ?? {};
    const lvl = (p.alertlevel || '').toLowerCase();
    out.push({
      id: `alert:gdacs:${p.eventtype ?? 'EV'}:${p.eventid ?? `${lat.toFixed(2)}:${lon.toFixed(2)}`}`,
      layer: 'alerts',
      category: 'alert',
      title: p.name || 'Allerta GDACS',
      subtitle: p.severitydata?.severitytext || p.htmldescription || p.country || 'Allerta protezione civile',
      lat,
      lon,
      source: 'GDACS (UN / European Commission)',
      status: lvl === 'red' ? 'critical' : lvl === 'orange' ? 'warn' : 'neutral',
      badge: `${p.eventtype ?? 'ALL'} · ${p.alertlevel ?? 'Green'}`.slice(0, 14),
      updatedAt: p.datemodified,
      url: p.url?.report,
    });
  }
  return out;
}

/**
 * Aggregates real-time earthquakes (INGV Italy 7d M1.5+ & USGS 2.5+ global), GDACS emergencies, and NASA EONET hazards (no API keys).
 */
export class AlertsService {
  private cache: EverydayPoiRecord[] = [];
  private fetchedAt = 0;
  private pending: Promise<EverydayPoiRecord[]> | null = null;

  private async ensureLoaded(): Promise<EverydayPoiRecord[]> {
    if (Date.now() - this.fetchedAt < ALERTS_CACHE_TTL_MS && this.cache.length > 0) {
      return this.cache;
    }
    if (this.pending) return this.pending;

    this.pending = (async () => {
      try {
        const [ingvRes, usgsRes, gdacsRes, eonetRes] = await Promise.allSettled([
          fetch(buildIngv7dUrl(), { signal: AbortSignal.timeout(4500) }),
          fetch(USGS_URL, { signal: AbortSignal.timeout(4500) }),
          fetch(GDACS_URL, { signal: AbortSignal.timeout(4500) }),
          fetch(EONET_URL, { signal: AbortSignal.timeout(4500) }),
        ]);

        const items: EverydayPoiRecord[] = [];
        if (ingvRes.status === 'fulfilled' && ingvRes.value.ok && ingvRes.value.status !== 204) {
          try {
            const data = (await ingvRes.value.json()) as { features?: EarthquakeFeature[] };
            if (Array.isArray(data.features)) items.push(...parseEarthquakeFeatures(data.features, 'INGV'));
          } catch {
            // Empty or malformed INGV response must not abort other feeds
          }
        }
        if (usgsRes.status === 'fulfilled' && usgsRes.value.ok && usgsRes.value.status !== 204) {
          try {
            const data = (await usgsRes.value.json()) as { features?: EarthquakeFeature[] };
            if (Array.isArray(data.features)) items.push(...parseEarthquakeFeatures(data.features, 'USGS'));
          } catch {
            // Isolate per-feed parse errors
          }
        }
        if (gdacsRes.status === 'fulfilled' && gdacsRes.value.ok && gdacsRes.value.status !== 204) {
          try {
            const data = (await gdacsRes.value.json()) as { features?: GdacsFeatureRaw[] };
            if (Array.isArray(data.features)) items.push(...parseGdacsFeatures(data.features));
          } catch {
            // Isolate per-feed parse errors
          }
        }
        if (eonetRes.status === 'fulfilled' && eonetRes.value.ok && eonetRes.value.status !== 204) {
          try {
            const data = (await eonetRes.value.json()) as { events?: EonetEventRaw[] };
            if (Array.isArray(data.events)) items.push(...parseEonetEvents(data.events));
          } catch {
            // Isolate per-feed parse errors
          }
        }

        if (items.length > 0) {
          this.cache = dedupePois(items);
          this.fetchedAt = Date.now();
        }
      } catch {
        // Keep stale cache
      } finally {
        this.pending = null;
      }
      return this.cache;
    })();

    return this.pending;
  }

  async getInBounds(bounds: BoundingBox, limit = 120): Promise<EverydayPoiRecord[]> {
    const all = await this.ensureLoaded();
    return filterItemsInBounds(all, bounds, limit);
  }
}
