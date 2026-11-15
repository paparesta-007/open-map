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
 * Ramer-Douglas-Peucker simplification that preserves street turns, roundabouts, and motorway exits
 * even on 700+ km intercity FlixBus routes without wasting vertices on straight highway stretches.
 */
function rdpSimplify(
  coords: Array<[number, number]>,
  epsilonDeg: number,
): Array<[number, number]> {
  if (coords.length <= 2) return coords;

  const keep = new Uint8Array(coords.length);
  keep[0] = 1;
  keep[coords.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, coords.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;

    const [latA, lonA] = coords[start];
    const [latB, lonB] = coords[end];
    const cosMid = Math.max(0.2, Math.cos(((latA + latB) * 0.5 * Math.PI) / 180));
    const dx = (lonB - lonA) * cosMid;
    const dy = latB - latA;
    const lenSq = dx * dx + dy * dy;

    let maxDist = 0;
    let maxIdx = -1;
    for (let i = start + 1; i < end; i++) {
      const [latP, lonP] = coords[i];
      const px = (lonP - lonA) * cosMid;
      const py = latP - latA;
      let dist: number;
      if (lenSq < 1e-14) {
        dist = Math.hypot(px, py);
      } else {
        const t = Math.max(0, Math.min(1, (px * dx + py * dy) / lenSq));
        dist = Math.hypot(px - t * dx, py - t * dy);
      }
      if (dist > maxDist) {
        maxDist = dist;
        maxIdx = i;
      }
    }

    if (maxDist > epsilonDeg && maxIdx !== -1) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < coords.length; i++) {
    if (keep[i]) out.push(coords[i]);
  }
  return out;
}

/**
 * Limits returned polyline points using shape-preserving RDP simplification so turns and exits remain sharp.
 */
function decimatePolyline(coords: Array<[number, number]>, maxPoints = 2200): Array<[number, number]> {
  if (coords.length <= maxPoints) return coords;
  // Start around ~9m tolerance (0.000085 deg) and relax only if route is ultra-long (>2200 vertices kept)
  let eps = 0.000085;
  let simplified = rdpSimplify(coords, eps);
  while (simplified.length > maxPoints && eps < 0.0012) {
    eps *= 1.6;
    simplified = rdpSimplify(simplified, eps);
  }
  if (simplified.length <= maxPoints) return simplified;

  const out: Array<[number, number]> = [];
  for (let i = 0; i < maxPoints; i++) {
    const idx =
      i === maxPoints - 1
        ? simplified.length - 1
        : Math.floor((i * (simplified.length - 1)) / (maxPoints - 1));
    out.push(simplified[idx]);
  }
  return out;
}

export class RouteGeometryService {
  private readonly cache = new Map<string, CachedGeometry>();
  private readonly inFlight = new Map<string, Promise<Array<[number, number]>>>();
  private readonly fetchImpl: typeof fetch;
  private readonly enabled: boolean;
  private railwayCooldownUntil = 0;
  private roadCooldownUntil = 0;
  private activeExternalRequests = 0;
  private readonly waitQueue: Array<() => void> = [];

  constructor(options?: { fetchFn?: typeof fetch; enabled?: boolean }) {
    this.fetchImpl = options?.fetchFn ?? fetch;
    this.enabled = options?.enabled ?? true;
  }

  private async runWithConcurrencyLimit<T>(fn: () => Promise<T>): Promise<T> {
    if (this.activeExternalRequests >= 12) {
      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve);
      });
    }
    this.activeExternalRequests++;
    try {
      return await fn();
    } finally {
      this.activeExternalRequests--;
      const next = this.waitQueue.shift();
      if (next) next();
    }
  }

  /**
   * Returns cached geometry immediately if available (0ms), otherwise undefined.
   */
  getCachedShape(cacheKey: string): Array<[number, number]> | undefined {
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.coords;
    }
    return undefined;
  }

  /**
   * Snaps ordered GTFS stops onto real roads (OSRM) or railway tracks (Signal OSM Rail)
   * when a GTFS feed omits `shapes.txt`.
   */
  async snapStopsToNetwork(
    cacheKey: string,
    vehicleType: VehicleType,
    stops: Array<{ lat: number; lon: number }>,
    options?: {
      allowSegmentedFallback?: boolean;
      maxWaypoints?: number;
      timeoutMs?: number;
    },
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

    const timeoutMs = options?.timeoutMs ?? (vehicleType === 'bus' ? 3200 : 1800);
    const allowSegmented = options?.allowSegmentedFallback ?? true;
    const defaultMaxWp = vehicleType === 'train' ? 10 : 25;
    const maxWaypoints = options?.maxWaypoints ?? defaultMaxWp;

    const promise = (async () => {
      try {
        const waypoints = sampleWaypoints(stops, maxWaypoints);
        const snapped = await this.runWithConcurrencyLimit(() =>
          vehicleType === 'train'
            ? this.routeRailway(waypoints, timeoutMs, allowSegmented)
            : this.routeRoad(waypoints, timeoutMs),
        );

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
    timeoutMs: number,
  ): Promise<Array<[number, number]> | null> {
    if (Date.now() < this.roadCooldownUntil) return null;
    const coordStr = waypoints.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    const url = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&continue_straight=false`;
    const res = await this.fetchOsrmGeojson(url, timeoutMs);
    if (res.networkFailed) {
      this.roadCooldownUntil = Date.now() + 45_000;
    }
    return res.coords;
  }

  private async routeRailway(
    waypoints: Array<{ lat: number; lon: number }>,
    timeoutMs: number,
    allowSegmentedFallback: boolean,
  ): Promise<Array<[number, number]> | null> {
    if (Date.now() < this.railwayCooldownUntil) return null;
    const coordStr = waypoints.map((p) => `${p.lon.toFixed(5)},${p.lat.toFixed(5)}`).join(';');
    const radiuses = waypoints.map(() => '5000').join(';');
    const fullUrl = `https://signal.eu.org/osm/eu/route/v1/train/${coordStr}?overview=full&geometries=geojson&radiuses=${radiuses}&continue_straight=false`;
    const full = await this.fetchOsrmGeojson(fullUrl, timeoutMs);
    if (full.coords && full.coords.length >= 2) return full.coords;
    if (full.networkFailed) {
      this.railwayCooldownUntil = Date.now() + 45_000;
      return null;
    }

    // Parallel fallback only when requested (e.g. single train selection) and Signal responded quickly with NoRoute
    if (!allowSegmentedFallback || waypoints.length > 9) return null;
    const segResults = await Promise.all(
      waypoints.slice(0, -1).map(async (a, i) => {
        const b = waypoints[i + 1];
        const segUrl = `https://signal.eu.org/osm/eu/route/v1/train/${a.lon.toFixed(5)},${a.lat.toFixed(5)};${b.lon.toFixed(5)},${b.lat.toFixed(5)}?overview=full&geometries=geojson&radiuses=5000;5000&continue_straight=false`;
        const seg = await this.fetchOsrmGeojson(segUrl, timeoutMs);
        return { a, b, coords: seg.coords };
      }),
    );

    const combined: Array<[number, number]> = [];
    for (const { a, b, coords } of segResults) {
      if (coords && coords.length >= 2) {
        if (combined.length > 0) combined.push(...coords.slice(1));
        else combined.push(...coords);
      } else {
        if (combined.length === 0) combined.push([a.lat, a.lon]);
        combined.push([b.lat, b.lon]);
      }
    }
    return combined.length >= 2 ? combined : null;
  }

  private async fetchOsrmGeojson(
    url: string,
    timeoutMs = 1700,
  ): Promise<{ coords: Array<[number, number]> | null; networkFailed: boolean }> {
    try {
      const res = await this.fetchImpl(url, {
        headers: {
          Accept: 'application/json',
          'User-Agent': USER_AGENT,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) return { coords: null, networkFailed: res.status >= 500 || res.status === 429 };
      const json = (await res.json()) as {
        code?: string;
        routes?: Array<{ geometry?: { coordinates?: Array<[number, number]> } }>;
      };
      if (json.code !== 'Ok') return { coords: null, networkFailed: false };
      const raw = json.routes?.[0]?.geometry?.coordinates;
      if (!Array.isArray(raw) || raw.length < 2) return { coords: null, networkFailed: false };
      // GeoJSON is [lon, lat] -> convert to [lat, lon]
      return { coords: raw.map(([lon, lat]) => [lat, lon]), networkFailed: false };
    } catch {
      return { coords: null, networkFailed: true };
    }
  }
}
