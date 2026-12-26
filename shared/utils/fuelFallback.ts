import type { BoundingBox, FuelStationRecord } from '../types';

const OVERPASS_URLS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://lz4.overpass-api.de/api/interpreter',
];
const CACHE_TTL_MS = 60_000;
const cache = new Map<string, { ts: number; stations: FuelStationRecord[] }>();

interface OverpassElement {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  center?: { lat: number; lon: number };
  tags?: Record<string, string>;
}

/**
 * Fallback query to OpenStreetMap Overpass (`amenity=fuel`) when the backend
 * MIMIT fuel cache is empty or outside Italy.
 */
export async function fetchOverpassFuelFallback(
  bounds: BoundingBox,
  max = 120,
  signal?: AbortSignal,
): Promise<FuelStationRecord[]> {
  const s = (Math.floor(bounds.minLat * 50) / 50).toFixed(2);
  const n = (Math.ceil(bounds.maxLat * 50) / 50).toFixed(2);
  const w = (Math.floor(bounds.minLon * 50) / 50).toFixed(2);
  const e = (Math.ceil(bounds.maxLon * 50) / 50).toFixed(2);
  const key = `${s},${w},${n},${e}`;

  const cached = cache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.stations.slice(0, max);
  }

  const query = `[out:json][timeout:10];(node["amenity"="fuel"](${s},${w},${n},${e});way["amenity"="fuel"](${s},${w},${n},${e}););out center ${Math.min(200, max)};`;

  let json: { elements?: OverpassElement[] } | null = null;
  for (const endpoint of OVERPASS_URLS) {
    if (signal?.aborted) return [];
    const mirrorCtrl = new AbortController();
    const onParentAbort = () => mirrorCtrl.abort();
    signal?.addEventListener('abort', onParentAbort, { once: true });
    const timeout = setTimeout(() => mirrorCtrl.abort(), 6_000);
    try {
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `data=${encodeURIComponent(query)}`,
        signal: mirrorCtrl.signal,
      });
      if (res.ok) {
        json = (await res.json()) as { elements?: OverpassElement[] };
        if (json?.elements) break;
      }
    } catch {
      // Try next Overpass mirror
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onParentAbort);
    }
  }
  if (!json) return [];
  const out: FuelStationRecord[] = [];
  for (const el of json.elements ?? []) {
    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (typeof lat !== 'number' || typeof lon !== 'number') continue;
    const tags = el.tags ?? {};
    const brand = tags.brand || tags.operator || tags.name || 'Distributore';
    const name = tags.name || brand;
    const addrParts = [tags['addr:street'], tags['addr:housenumber']].filter(Boolean);
    out.push({
      id: `osm-${el.type}-${el.id}`,
      operator: tags.operator || brand,
      brand,
      stationType: 'Stradale',
      name,
      address: addrParts.join(' ') || '',
      city: tags['addr:city'] || '',
      province: '',
      lat,
      lon,
      prices: [],
    });
    if (out.length >= max) break;
  }

  cache.set(key, { ts: Date.now(), stations: out });
  if (cache.size > 40) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  return out;
}
