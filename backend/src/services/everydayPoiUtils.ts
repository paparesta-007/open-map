import type { BoundingBox, EverydayPoiRecord } from '../types.js';
import { haversineDistanceMeters, isInLonRange } from '../utils/geo.js';

export interface GridCellSpec {
  key: string;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  centerLat: number;
  centerLon: number;
}

export interface PhotonFeatureRaw {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    osm_type?: string;
    osm_id?: number;
    osm_key?: string;
    osm_value?: string;
    name?: string;
    street?: string;
    housenumber?: string;
    city?: string;
    locality?: string;
    postcode?: string;
  };
}

/**
 * Filter items matching the viewport bounding box, capped cleanly.
 */
export function filterItemsInBounds<T extends { lat: number; lon: number }>(
  items: T[],
  bounds: BoundingBox,
  limit = 200,
): T[] {
  const out: T[] = [];
  for (const item of items) {
    if (
      Number.isFinite(item.lat) &&
      Number.isFinite(item.lon) &&
      item.lat >= bounds.minLat &&
      item.lat <= bounds.maxLat &&
      isInLonRange(item.lon, bounds.minLon, bounds.maxLon)
    ) {
      out.push(item);
      if (out.length >= limit) break;
    }
  }
  return out;
}

/**
 * Round-robin interleave buckets so dense layers never starve sparse layers (e.g. alerts/ev/locker).
 */
export function interleaveRoundRobin<T>(buckets: T[][], limit: number): T[] {
  const out: T[] = [];
  let idx = 0;
  let progressed = true;
  while (out.length < limit && progressed) {
    progressed = false;
    for (let b = 0; b < buckets.length; b += 1) {
      const bucket = buckets[b];
      if (idx < bucket.length) {
        out.push(bucket[idx]);
        progressed = true;
        if (out.length >= limit) break;
      }
    }
    idx += 1;
  }
  return out;
}

/**
 * Run a promise with an upper time budget, returning `fallback` on timeout so slow mirrors never hang an aggregate endpoint.
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  fallback: T,
): Promise<T> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(fallback);
      }
    }, timeoutMs);
    promise
      .then((val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      })
      .catch(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(fallback);
        }
      });
  });
}

/**
 * Expand a viewport bounding box into a capped list of regular lat/lon grid cells
 * centered around the viewport midpoint so edge pans hit warm cache keys.
 */
export function boundsToGridCells(
  bounds: BoundingBox,
  cellSizeDeg = 0.14,
  maxCells = 3,
): GridCellSpec[] {
  const latSpan = bounds.maxLat - bounds.minLat;
  const lonSpan = bounds.maxLon >= bounds.minLon ? bounds.maxLon - bounds.minLon : 360;
  if (latSpan > 4.5 || lonSpan > 5.5) {
    return [];
  }

  const centerLat = (bounds.minLat + bounds.maxLat) / 2;
  const centerLon = (bounds.minLon + bounds.maxLon) / 2;

  const latIdxMin = Math.floor(bounds.minLat / cellSizeDeg);
  const latIdxMax = Math.floor(bounds.maxLat / cellSizeDeg);
  const lonIdxMin = Math.floor(bounds.minLon / cellSizeDeg);
  const lonIdxMax = Math.floor(bounds.maxLon / cellSizeDeg);

  const cells: Array<{ spec: GridCellSpec; dist: number }> = [];
  for (let la = latIdxMin; la <= latIdxMax; la += 1) {
    for (let lo = lonIdxMin; lo <= lonIdxMax; lo += 1) {
      const minLat = Number((la * cellSizeDeg).toFixed(4));
      const maxLat = Number(((la + 1) * cellSizeDeg).toFixed(4));
      const minLon = Number((lo * cellSizeDeg).toFixed(4));
      const maxLon = Number(((lo + 1) * cellSizeDeg).toFixed(4));
      const cLat = (minLat + maxLat) / 2;
      const cLon = (minLon + maxLon) / 2;
      cells.push({
        spec: {
          key: `${la}:${lo}`,
          minLat,
          maxLat,
          minLon,
          maxLon,
          centerLat: cLat,
          centerLon: cLon,
        },
        dist: haversineDistanceMeters(centerLat, centerLon, cLat, cLon),
      });
    }
  }

  cells.sort((a, b) => a.dist - b.dist);
  return cells.slice(0, maxCells).map((c) => c.spec);
}

/**
 * Spatial cell cache with TTL, short empty TTL (prevents poisoning cache on upstream timeout), and in-flight dedupe.
 */
export class GridCellCache<T> {
  private readonly entries = new Map<string, { expiresAt: number; data: T[] }>();
  private readonly pending = new Map<string, Promise<T[]>>();

  constructor(
    private readonly ttlMs: number,
    private readonly maxEntries = 240,
    private readonly emptyTtlMs = 30_000,
  ) {}

  getCachedIfFresh(key: string): T[] | null {
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > Date.now() && cached.data.length > 0) {
      return cached.data;
    }
    return null;
  }

  async getOrLoad(key: string, loader: () => Promise<T[]>): Promise<T[]> {
    const now = Date.now();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.data;
    }

    const inflight = this.pending.get(key);
    if (inflight) return inflight;

    const promise = loader()
      .then((data) => {
        const effectiveTtl = data.length > 0 ? this.ttlMs : this.emptyTtlMs;
        this.entries.set(key, { expiresAt: Date.now() + effectiveTtl, data });
        if (this.entries.size > this.maxEntries) {
          const oldest = this.entries.keys().next().value;
          if (oldest !== undefined) this.entries.delete(oldest);
        }
        return data;
      })
      .catch(() => cached?.data ?? [])
      .finally(() => {
        this.pending.delete(key);
      });

    this.pending.set(key, promise);
    return promise;
  }
}

const MAX_QUEUE_SIZE = 8;
let overpassQueue: Promise<unknown> = Promise.resolve();
let overpassQueuedCount = 0;
const OVERPASS_MIRRORS = [
  'https://overpass.openstreetmap.fr/api/interpreter',
  'https://overpass-api.de/api/interpreter',
];
const overpassMirrorCooldownUntil = new Map<string, number>();
let photonCooldownUntil = 0;
let nominatimQueue: Promise<unknown> = Promise.resolve();
let nominatimQueuedCount = 0;
let lastNominatimAt = 0;
let nominatimCooldownUntil = 0;

/**
 * Validates that an external URL uses http/https and does not target loopback, link-local,
 * cloud metadata (169.254.169.254), or private RFC1918 / IPv6 ULA ranges.
 */
export function isSafeExternalHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) {
      return false;
    }
    if (host === '::1' || host === '0.0.0.0' || host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
      return false;
    }
    const ipv4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (ipv4) {
      const a = Number(ipv4[1]);
      const b = Number(ipv4[2]);
      if (a === 0 || a === 10 || a === 127) return false;
      if (a === 169 && b === 254) return false;
      if (a === 172 && b >= 16 && b <= 31) return false;
      if (a === 192 && b === 168) return false;
      if (a === 100 && b >= 64 && b <= 127) return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function isOverpassInCooldown(): boolean {
  const now = Date.now();
  return OVERPASS_MIRRORS.every((m) => now < (overpassMirrorCooldownUntil.get(m) ?? 0));
}

export interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

interface NominatimSearchHit {
  osm_type?: string;
  osm_id?: number;
  lat?: string;
  lon?: string;
  name?: string;
  address?: {
    road?: string;
    house_number?: string;
    city?: string;
    town?: string;
    village?: string;
  };
  extratags?: Record<string, string>;
}

/**
 * Query Nominatim with bracketed OSM tag syntax `[amenity=...]` inside a bounded viewbox.
 * Honors OSM Foundation Usage Policy (1 req/sec serialized queue, User-Agent, 30s backoff on 429).
 */
export async function fetchNominatimAmenityElements(
  amenity: string,
  bounds: Pick<BoundingBox, 'minLat' | 'maxLat' | 'minLon' | 'maxLon'>,
  limit = 40,
  timeoutMs = 3_500,
): Promise<OverpassElement[]> {
  const run = async (): Promise<OverpassElement[]> => {
    if (Date.now() < nominatimCooldownUntil) {
      return [];
    }
    const elapsed = Date.now() - lastNominatimAt;
    if (lastNominatimAt > 0 && elapsed < 1_050) {
      await new Promise((resolve) => setTimeout(resolve, 1_050 - elapsed));
    }
    lastNominatimAt = Date.now();

    try {
      const viewbox = `${bounds.minLon.toFixed(4)},${bounds.maxLat.toFixed(4)},${bounds.maxLon.toFixed(4)},${bounds.minLat.toFixed(4)}`;
      const url = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(`[amenity=${amenity}]`)}&viewbox=${viewbox}&bounded=1&format=jsonv2&extratags=1&addressdetails=1&limit=${limit}`;
      const res = await fetch(url, {
        headers: {
          'User-Agent': 'LiveTracking/1.0 (+https://github.com/livetracking)',
          'Accept-Language': 'it,en;q=0.8',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429 || res.status >= 500) {
        nominatimCooldownUntil = Date.now() + 30_000;
        return [];
      }
      if (!res.ok) return [];
      const hits = (await res.json()) as NominatimSearchHit[];
      if (!Array.isArray(hits)) return [];

      const out: OverpassElement[] = [];
      for (const hit of hits) {
        const lat = Number(hit.lat);
        const lon = Number(hit.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        const type: OverpassElement['type'] =
          hit.osm_type === 'way' ? 'way' : hit.osm_type === 'relation' ? 'relation' : 'node';
        const tags: Record<string, string> = { ...(hit.extratags ?? {}), amenity };
        if (hit.name && !tags.name) tags.name = hit.name;
        if (hit.address?.road && !tags['addr:street']) tags['addr:street'] = hit.address.road;
        if (hit.address?.house_number && !tags['addr:housenumber']) {
          tags['addr:housenumber'] = hit.address.house_number;
        }
        out.push({
          type,
          id: typeof hit.osm_id === 'number' ? hit.osm_id : Math.round(Math.abs(lat * 1e6 + lon * 1e3)),
          lat,
          lon,
          tags,
        });
      }
      return out;
    } catch {
      nominatimCooldownUntil = Date.now() + 20_000;
      return [];
    }
  };

  if (nominatimQueuedCount >= MAX_QUEUE_SIZE) {
    return [];
  }
  nominatimQueuedCount++;
  const next = nominatimQueue
    .then(run, run)
    .finally(() => {
      nominatimQueuedCount = Math.max(0, nominatimQueuedCount - 1);
    });
  nominatimQueue = next.catch(() => []);
  return next;
}

/**
 * Query Overpass sequentially across mirrors with queue cap, per-mirror cooldown and strict timeout.
 */
export async function fetchOverpassElements(
  query: string,
  timeoutMs = 3_200,
): Promise<OverpassElement[]> {
  if (overpassQueuedCount >= MAX_QUEUE_SIZE || isOverpassInCooldown()) {
    return [];
  }
  const run = async (): Promise<OverpassElement[]> => {
    for (const mirror of OVERPASS_MIRRORS) {
      if (Date.now() < (overpassMirrorCooldownUntil.get(mirror) ?? 0)) {
        continue;
      }
      try {
        const res = await fetch(mirror, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            'User-Agent': 'LiveTracking/1.0 (+https://github.com/livetracking)',
          },
          body: new URLSearchParams({ data: query }).toString(),
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (res.status === 429 || res.status >= 500) {
          overpassMirrorCooldownUntil.set(mirror, Date.now() + 30_000);
          continue;
        }
        if (!res.ok) continue;
        const json = (await res.json()) as { elements?: OverpassElement[] };
        return Array.isArray(json.elements) ? json.elements : [];
      } catch {
        overpassMirrorCooldownUntil.set(mirror, Date.now() + 25_000);
      }
    }
    return [];
  };

  overpassQueuedCount++;
  const next = overpassQueue
    .then(run, run)
    .finally(() => {
      overpassQueuedCount = Math.max(0, overpassQueuedCount - 1);
    });
  overpassQueue = next.catch(() => []);
  return next;
}

/**
 * Ultra-fast (~350-500ms) OSM POI fallback using Komoot Photon `osm_tag` filter when Overpass is slow/congested.
 */
export async function fetchPhotonOsmTagFeatures(
  queries: string[],
  osmTag: string,
  centerLat: number,
  centerLon: number,
  limit = 40,
): Promise<PhotonFeatureRaw[]> {
  if (Date.now() < photonCooldownUntil) return [];

  const seen = new Set<string>();
  const out: PhotonFeatureRaw[] = [];
  const results = await Promise.all(
    queries.map(async (q) => {
      try {
        const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&lat=${centerLat.toFixed(4)}&lon=${centerLon.toFixed(4)}&osm_tag=${encodeURIComponent(osmTag)}&limit=${limit}`;
        const res = await fetch(url, { signal: AbortSignal.timeout(2_500) });
        if (res.status === 429 || res.status >= 500) {
          photonCooldownUntil = Date.now() + 30_000;
          return [];
        }
        if (!res.ok) return [];
        const json = (await res.json()) as { features?: PhotonFeatureRaw[] };
        return json.features ?? [];
      } catch {
        photonCooldownUntil = Date.now() + 30_000;
        return [];
      }
    }),
  );

  for (const features of results) {
    for (const f of features) {
      const key = `${f.properties?.osm_type ?? 'N'}:${f.properties?.osm_id ?? Math.random()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(f);
    }
  }
  return out;
}

/**
 * Extract lat/lon from an Overpass node, way, or relation element.
 */
export function extractOverpassCoords(el: OverpassElement): { lat: number; lon: number } | null {
  const lat = el.lat ?? el.center?.lat;
  const lon = el.lon ?? el.center?.lon;
  if (typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return null;
  }
  return { lat, lon };
}

/**
 * Parse XML attributes cleanly from an opening or self-closing XML tag fragment.
 */
export function parseXmlAttributes(attrText: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /([A-Za-z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(attrText)) !== null) {
    out[match[1]] = match[2];
  }
  return out;
}

/**
 * Deduplicate EverydayPoiRecord items preserving the first entry per id.
 */
export function dedupePois(items: EverydayPoiRecord[]): EverydayPoiRecord[] {
  const seen = new Set<string>();
  const out: EverydayPoiRecord[] = [];
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}
