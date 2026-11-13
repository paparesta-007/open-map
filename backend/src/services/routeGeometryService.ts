import type { VehicleType } from '../types.js';

const USER_AGENT = 'GlobalTransit3D/1.0 (+https://github.com/global-transit-3d)';
const CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const MAX_CACHE = 250;

interface CachedGeometry {
  coords: Array<[number, number]>;
  expiresAt: number;
}

function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.set(key, value);
}

/**
 * Downsamples a list of coordinates to at most `maxCount` evenly spaced waypoints,
 * always preserving the first and last stop.
 */
function sampleWaypoints(
  pts: Array<{ lat: number; lon: number }>,
  maxCount: number,
): Array<{ lat: number; lon: number }> {
  if (pts.length <= maxCount) return pts;
  const out: Array<{ lat: number; lon: number }> = [];
  for (let i = 0; i < maxCount; i++) {
    const idx =
      i === maxCount - 1
        ? pts.length - 1
        : Math.floor((i * (pts.length - 1)) / (maxCount - 1));
    out.push(pts[idx]);
  }
  return out;
}

/**
 * Limits returned polyline points so Cesium polylines remain silky-smooth at 60 FPS.
 */
function decimatePolyline(coords: Array<[number, number]>, maxPoints = 550): Array<[number, number]> {
  if (coords.length <= maxPoints) return coords;
  const out: Array<[number, number]> = [];
  for (let i = 0; i < maxPoints; i++) {
    const idx =
      i === maxPoints - 1
        ? coords.length - 1
        : Math.floor((i * (coords.length - 1)) / (maxPoints - 1));
    out.push(coords[idx]);
  }
  return out;
}

export class RouteGeometryService {
  private readonly cache = new Map<string, CachedGeometry>();
  private readonly inFlight = new Map<string, Promise<Array<[number, number]>>>();
  private readonly fetchImpl: typeof fetch;
  private readonly enabled: boolean;

  constructor(options?: { fetchFn?: typeof fetch; enabled?: boolean }) {
    this.fetchImpl = options?.fetchFn ?? fetch;
    this.enabled = options?.enabled ?? true;
  }

  /**
   * Snaps ordered GTFS stops onto real roads (OSRM) or railway tracks (Signal OSM Rail)
   * when a GTFS feed omits `shapes.txt`.
   */
  async snapStopsToNetwork(
    cacheKey: string,
    vehicleType: VehicleType,
    stops: Array<{ lat: number; lon: number }>,
  ): Promise<Array<[number, number]>> {
    const straightFallback = (): Array<[number, number]> =>
      stops.map((s) => [s.lat, s.lon]);

    if (stops.length < 2) return straightFallback();
    if (!this.enabled || (vehicleType !== 'bus' && vehicleType !== 'tram' && vehicleType !== 'train')) {
      return straightFallback();
    }

    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return cached.coords;
    }

    const existingPromise = this.inFlight.get(cacheKey);
    if (existingPromise) return existingPromise;

    const promise = (async () => {
      try {
        const waypoints = sampleWaypoints(stops, vehicleType === 'train' ? 16 : 24);
        const snapped =
          vehicleType === 'train'
            ? await this.routeRailway(waypoints)
            : await this.routeRoad(waypoints);

        const result = snapped && snapped.length >= 2 ? decimatePolyline(snapped) : straightFallback();
        if (snapped && snapped.length >= 2) {
          setBoundedLru(
            this.cache,
            cacheKey,
            { coords: result, expiresAt: Date.now() + CACHE_TTL_MS },
            MAX_CACHE,
          );
        }
        return result;
      } catch {
        return straightFallback();
      } finally {
        this.inFlight.delete(cacheKey);
      }
    })();

    this.inFlight.set(cacheKey, promise);
    return promise;
  }

  private async routeRoad(
    waypoints: Array<{ lat: number; lon: number }>,
  ): Promise<Array<[number, number]> | null> {
    const coordStr = waypoints.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&continue_straight=false`;
    return this.fetchOsrmGeojson(url);
  }

  private async routeRailway(
    waypoints: Array<{ lat: number; lon: number }>,
  ): Promise<Array<[number, number]> | null> {
    const coordStr = waypoints.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    const radiuses = waypoints.map(() => '5000').join(';');
    const fullUrl = `https://signal.eu.org/osm/eu/route/v1/train/${coordStr}?overview=full&geometries=geojson&radiuses=${radiuses}&continue_straight=false`;
    const full = await this.fetchOsrmGeojson(fullUrl);
    if (full && full.length >= 2) return full;

    // Fallback: route station-to-station segments independently so one terminus switch never breaks the whole route
    const combined: Array<[number, number]> = [];
    for (let i = 0; i < waypoints.length - 1; i++) {
      const a = waypoints[i];
      const b = waypoints[i + 1];
      const segUrl = `https://signal.eu.org/osm/eu/route/v1/train/${a.lon.toFixed(5)},${a.lat.toFixed(5)};${b.lon.toFixed(5)},${b.lat.toFixed(5)}?overview=full&geometries=geojson&radiuses=5000;5000&continue_straight=false`;
      const seg = await this.fetchOsrmGeojson(segUrl);
      if (seg && seg.length >= 2) {
        if (combined.length > 0) combined.push(...seg.slice(1));
        else combined.push(...seg);
      } else {
        if (combined.length === 0) combined.push([a.lat, a.lon]);
        combined.push([b.lat, b.lon]);
      }
    }
    return combined.length >= 2 ? combined : null;
  }

  private async fetchOsrmGeojson(url: string): Promise<Array<[number, number]> | null> {
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(4500),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as {
        code?: string;
        routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
      };
      if (json.code !== 'Ok') return null;
      const raw = json.routes?.[0]?.geometry?.coordinates;
      if (!Array.isArray(raw) || raw.length < 2) return null;
      // GeoJSON is [lon, lat] -> convert to [lat, lon]
      return raw.map(([lon, lat]) => [lat, lon]);
    } catch {
      return null;
    }
  }
}
