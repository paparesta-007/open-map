import type { RouteStopInfo, VehicleRecord, VehicleRouteDetails, VehicleType } from '../types';

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const MAX_CACHED_PATHS = 280;
const NEGATIVE_TTL_MS = 180_000;
const POSITIVE_TTL_MS = 12 * 60_000;
const MIN_BG_FETCH_INTERVAL_MS = 700;

export interface CompiledSimPath {
  coords: Array<[number, number]>;
  cumDistMeters: Float64Array;
  segBearings: Float32Array;
  totalMeters: number;
  expiresAt: number;
}

export interface SimPathProjection {
  segIdx: number;
  distAlongMeters: number;
  crossTrackMeters: number;
  segBearing: number;
}

function fastSegmentMetersAndBearing(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number,
): { distMeters: number; bearingDeg: number } {
  const phi1 = lat1 * DEG_TO_RAD;
  const phi2 = lat2 * DEG_TO_RAD;
  const dPhi = phi2 - phi1;
  const dLambda = (lon2 - lon1) * DEG_TO_RAD;
  const cosMid = Math.cos((phi1 + phi2) * 0.5);
  const x = dLambda * cosMid * EARTH_RADIUS_M;
  const y = dPhi * EARTH_RADIUS_M;
  const distMeters = Math.hypot(x, y);
  const bearingDeg = ((Math.atan2(x, y) * RAD_TO_DEG) + 360) % 360;
  return { distMeters, bearingDeg };
}

/**
 * Compiles a [lat, lon][] polyline into typed-array cumulative distances and bearings
 * for low-CPU O(log N) LiveSim path advancement.
 */
export function compileSimRoutePath(
  rawCoords: Array<[number, number]>,
  ttlMs = POSITIVE_TTL_MS,
): CompiledSimPath | null {
  if (!Array.isArray(rawCoords) || rawCoords.length < 2) return null;
  const coords: Array<[number, number]> = [rawCoords[0]];
  for (let i = 1; i < rawCoords.length; i++) {
    const prev = coords[coords.length - 1];
    const cur = rawCoords[i];
    if (
      Math.abs(cur[0] - prev[0]) > 1e-6 ||
      Math.abs(cur[1] - prev[1]) > 1e-6
    ) {
      const { distMeters } = fastSegmentMetersAndBearing(
        prev[0],
        prev[1],
        cur[0],
        cur[1],
      );
      // For long highway / coach segments with sparse GTFS shapes (>1.2km),
      // subdivide into ~450m segments to prevent angle snapping and straight-line cut artifacts
      if (distMeters > 1200 && distMeters < 100_000) {
        const steps = Math.min(30, Math.ceil(distMeters / 450));
        for (let s = 1; s < steps; s++) {
          const t = s / steps;
          coords.push([
            prev[0] + (cur[0] - prev[0]) * t,
            prev[1] + (cur[1] - prev[1]) * t,
          ]);
        }
      }
      coords.push(cur);
    }
  }
  if (coords.length < 2) return null;

  const n = coords.length;
  const cumDistMeters = new Float64Array(n);
  const segBearings = new Float32Array(n - 1);
  let total = 0;

  for (let i = 0; i < n - 1; i++) {
    const { distMeters, bearingDeg } = fastSegmentMetersAndBearing(
      coords[i][0],
      coords[i][1],
      coords[i + 1][0],
      coords[i + 1][1],
    );
    total += distMeters;
    cumDistMeters[i + 1] = total;
    segBearings[i] = bearingDeg;
  }

  if (total < 5) return null;

  return {
    coords,
    cumDistMeters,
    segBearings,
    totalMeters: total,
    expiresAt: Date.now() + ttlMs,
  };
}

/**
 * Projects (lat, lon) onto the nearest segment of a compiled route path,
 * preferring segments aligned with `headingHintDeg` on bidirectional routes.
 */
export function projectPointOntoSimPath(
  path: CompiledSimPath,
  lat: number,
  lon: number,
  headingHintDeg?: number,
): SimPathProjection {
  const { coords, cumDistMeters, segBearings } = path;
  const cosLat = Math.max(0.15, Math.cos(lat * DEG_TO_RAD));
  const px = lon * cosLat * EARTH_RADIUS_M * DEG_TO_RAD;
  const py = lat * EARTH_RADIUS_M * DEG_TO_RAD;

  let bestScore = Infinity;
  let bestCrossTrack = Infinity;
  let bestSegIdx = 0;
  let bestDistAlong = 0;

  for (let i = 0; i < coords.length - 1; i++) {
    const ax = coords[i][1] * cosLat * EARTH_RADIUS_M * DEG_TO_RAD;
    const ay = coords[i][0] * EARTH_RADIUS_M * DEG_TO_RAD;
    const bx = coords[i + 1][1] * cosLat * EARTH_RADIUS_M * DEG_TO_RAD;
    const by = coords[i + 1][0] * EARTH_RADIUS_M * DEG_TO_RAD;

    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq)) : 0;
    const cx = ax + abx * t;
    const cy = ay + aby * t;
    const crossDist = Math.hypot(px - cx, py - cy);

    let score = crossDist;
    if (headingHintDeg !== undefined && Number.isFinite(headingHintDeg)) {
      const diff = Math.abs(((((segBearings[i] - headingHintDeg) % 360) + 540) % 360) - 180);
      if (diff > 110) {
        score += 140; // Strongly prefer forward direction on twin-track or overlapping A->B / B->A loops
      }
    }

    if (score < bestScore) {
      bestScore = score;
      bestCrossTrack = crossDist;
      bestSegIdx = i;
      const segLen = cumDistMeters[i + 1] - cumDistMeters[i];
      bestDistAlong = cumDistMeters[i] + segLen * t;
    }
  }

  return {
    segIdx: bestSegIdx,
    distAlongMeters: bestDistAlong,
    crossTrackMeters: bestCrossTrack,
    segBearing: segBearings[bestSegIdx] ?? 0,
  };
}

/**
 * Advances `travelMeters` forward along a compiled route path using binary search.
 */
export function advanceAlongSimPath(
  path: CompiledSimPath,
  startDistMeters: number,
  travelMeters: number,
): { lat: number; lon: number; heading: number; reachedEnd: boolean } {
  const target = Math.max(0, Math.min(path.totalMeters, startDistMeters + Math.max(0, travelMeters)));
  const cum = path.cumDistMeters;
  const lastIdx = path.coords.length - 1;

  if (target >= path.totalMeters) {
    return {
      lat: path.coords[lastIdx][0],
      lon: path.coords[lastIdx][1],
      heading: path.segBearings[lastIdx - 1] ?? 0,
      reachedEnd: true,
    };
  }

  let lo = 0;
  let hi = lastIdx - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= target) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }

  const segStart = cum[lo];
  const segEnd = cum[lo + 1];
  const segLen = segEnd - segStart;
  const alpha = segLen > 0.01 ? (target - segStart) / segLen : 0;
  const a = path.coords[lo];
  const b = path.coords[lo + 1];

  return {
    lat: a[0] + (b[0] - a[0]) * alpha,
    lon: a[1] + (b[1] - a[1]) * alpha,
    heading: path.segBearings[lo] ?? 0,
    reachedEnd: false,
  };
}

export function getMaxRealisticSpeedMs(v: VehicleRecord): number {
  const isCoach = /flixbus|europa-flixbus|intercity|autostradale|marino|itabus/i.test(
    `${v.meta?.operator || ''} ${v.meta?.source || ''}`,
  );
  switch (v.type) {
    case 'aircraft':
      return 290;
    case 'train':
      return 84; // ~302 km/h
    case 'metro':
      return 22; // ~79 km/h
    case 'tram':
      return 15; // ~54 km/h
    case 'bus':
      return isCoach ? 30 : 17; // ~108 km/h motorway coach vs ~61 km/h urban bus
    case 'ship':
      return 24;
  }
}

/**
 * Computes time-of-day traffic congestion multiplier for urban road transit (bus/tram)
 * without requiring external paid API calls.
 */
export function getTimeOfDayTrafficMultiplier(nowEpochMs = Date.now()): number {
  const d = new Date(nowEpochMs);
  const hour = d.getHours() + d.getMinutes() / 60;
  // Morning rush hour: 07:30 - 09:30
  if (hour >= 7.5 && hour <= 9.5) return 0.76;
  // Midday off-peak: 09:30 - 12:00
  if (hour > 9.5 && hour < 12.0) return 0.94;
  // Lunch rush: 12:00 - 14:00
  if (hour >= 12.0 && hour <= 14.0) return 0.85;
  // Afternoon off-peak: 14:00 - 17:00
  if (hour > 14.0 && hour < 17.0) return 0.92;
  // Evening rush: 17:00 - 19:30
  if (hour >= 17.0 && hour <= 19.5) return 0.74;
  // Evening: 19:30 - 21:30
  if (hour > 19.5 && hour < 21.5) return 1.02;
  // Night free-flow: 21:30 - 06:30
  return 1.12;
}

/**
 * Computes effective simulation speed (m/s) from real-time GPS speed, empirical inter-update displacement,
 * upcoming-stop ETA / dwell time context, and time-of-day traffic dynamics.
 */
export function resolveLiveSimSpeedMs(params: {
  record: VehicleRecord;
  observedSpeedMs: number;
  simDtSec: number;
  nextStopEtaMs?: number;
  distToNextStopMeters?: number;
  nowEpochMs?: number;
}): { speedMs: number; maxHorizonSec: number } {
  const { record, observedSpeedMs, simDtSec, nextStopEtaMs, distToNextStopMeters, nowEpochMs } = params;
  const maxCap = getMaxRealisticSpeedMs(record);
  const isCoach = /flixbus|europa-flixbus|itabus|marinobus/i.test(
    `${record.meta?.operator || ''} ${record.meta?.source || ''}`,
  );
  const maxHorizonSec =
    record.type === 'aircraft' || record.type === 'ship'
      ? 45
      : record.type === 'train' || isCoach
        ? 55
        : 28;

  // 1. Prefer live sensor speed if reported (> 0.5 m/s)
  let baseSpeed = record.speed > 0.5 ? Math.min(maxCap, record.speed) : 0;

  // 2. Fallback to observed displacement velocity between consecutive real GPS snapshots
  if (baseSpeed <= 0.5 && observedSpeedMs > 0.6) {
    baseSpeed = Math.min(maxCap, observedSpeedMs);
  }

  // 3. Timetable / delay-aware pacing when approaching next stop with confirmed ETA
  if (
    nextStopEtaMs !== undefined &&
    distToNextStopMeters !== undefined &&
    nowEpochMs !== undefined &&
    distToNextStopMeters > 15 &&
    distToNextStopMeters < 150_000
  ) {
    const remainingSec = Math.max(6, (nextStopEtaMs - nowEpochMs) / 1000);
    const schedPace = Math.min(maxCap, distToNextStopMeters / remainingSec);
    if (baseSpeed <= 0.5 && schedPace > 1.2) {
      baseSpeed = schedPace;
    } else if (baseSpeed > 0.5 && schedPace > 1.0) {
      baseSpeed = baseSpeed * 0.7 + schedPace * 0.3;
    }
  }

  // Apply time-of-day traffic multiplier for urban road transit (buses/trams on public streets)
  const isSurfaceRoad = record.type === 'bus' || record.type === 'tram';
  if (isSurfaceRoad && baseSpeed > 0 && !isCoach) {
    const trafficMult = getTimeOfDayTrafficMultiplier(nowEpochMs ?? Date.now());
    baseSpeed = Math.min(maxCap, Math.max(1.0, baseSpeed * trafficMult));
  }

  let speedMs = baseSpeed;

  // 4. Stop platform approach & dwell time:
  // When approaching within 50 meters of upcoming stop, decelerate smoothly, and dwell if at platform
  if (
    distToNextStopMeters !== undefined &&
    distToNextStopMeters >= 0 &&
    distToNextStopMeters <= 50 &&
    (record.type === 'bus' || record.type === 'tram' || record.type === 'train' || record.type === 'metro')
  ) {
    if (distToNextStopMeters <= 12) {
      // Vehicle is at the stop platform: dwell while boarding
      if (
        nextStopEtaMs !== undefined &&
        nowEpochMs !== undefined &&
        nowEpochMs >= nextStopEtaMs - 35_000 &&
        nowEpochMs <= nextStopEtaMs + 25_000
      ) {
        speedMs = 0; // Dwelling at stop
      } else {
        speedMs = Math.min(speedMs, 1.5);
      }
    } else {
      // Smooth deceleration curve into stop: 12m to 50m
      const brakeFactor = Math.max(0.2, Math.sqrt(distToNextStopMeters / 50));
      speedMs = Math.min(speedMs, Math.max(1.5, speedMs * brakeFactor));
    }
  }

  // Gentle speed decay after > 16s without a fresh GPS ping so vehicles decelerate into stops instead of overshooting
  if (simDtSec > 16 && speedMs > 0) {
    const excessRatio = Math.min(1, (simDtSec - 16) / Math.max(12, maxHorizonSec - 16));
    speedMs *= 1 - excessRatio * 0.55;
  }

  return { speedMs, maxHorizonSec };
}

export function buildVehicleSimRouteKey(v: VehicleRecord): string {
  const src = v.meta?.source || 'feed';
  const trip = v.meta?.tripId || '';
  const route = v.meta?.rawRouteId || v.meta?.routeId || '';
  if (trip) return `${src}:t:${trip}`;
  if (route) return `${src}:r:${route}`;
  return `v:${v.id}`;
}

interface CacheEntry {
  path: CompiledSimPath | null;
  expiresAt: number;
  nextStopEtaMs?: number;
  nextStopDistMeters?: number;
}

/**
 * Bounded LRU route-path cache + concurrency-limited fetcher for LiveSim.
 * Prevents unbounded memory growth and cancels all pending HTTP calls when disabled/unmounted.
 */
export class SimRouteCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, AbortController>();
  private activeCount = 0;
  private readonly maxConcurrent = 1;
  private lastRequestStartMs = 0;

  get(key: string): CacheEntry | undefined {
    const hit = this.entries.get(key);
    if (!hit) return undefined;
    if (hit.expiresAt <= Date.now()) {
      this.entries.delete(key);
      return undefined;
    }
    // Refresh LRU order
    this.entries.delete(key);
    this.entries.set(key, hit);
    return hit;
  }

  setPath(
    key: string,
    coords: Array<[number, number]> | null | undefined,
    stops?: RouteStopInfo[],
  ): void {
    const compiled = coords && coords.length >= 2 ? compileSimRoutePath(coords) : null;
    const nextStop = stops?.find((s) => !s.isPassed) ?? stops?.find((s) => s.isNext);
    const nextStopEtaMs = nextStop?.realTimeMs ?? nextStop?.arrivalTimeMs ?? nextStop?.scheduledTimeMs;
    const nextStopProj =
      compiled && nextStop && Number.isFinite(nextStop.lat) && Number.isFinite(nextStop.lon)
        ? projectPointOntoSimPath(compiled, nextStop.lat, nextStop.lon)
        : null;
    const nextStopDistMeters = nextStopProj ? nextStopProj.distAlongMeters : undefined;

    if (this.entries.has(key)) {
      this.entries.delete(key);
    } else if (this.entries.size >= MAX_CACHED_PATHS) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey !== undefined) {
        this.entries.delete(oldestKey);
      }
    }

    this.entries.set(key, {
      path: compiled,
      expiresAt: Date.now() + (compiled ? POSITIVE_TTL_MS : NEGATIVE_TTL_MS),
      nextStopEtaMs,
      nextStopDistMeters,
    });
  }

  requestBackgroundRoute(
    v: VehicleRecord,
    apiHttpBase: string,
    onLoaded: () => void,
  ): void {
    if (v.type !== 'bus' && v.type !== 'tram' && v.type !== 'train') return;
    if (v.id.startsWith('trip:')) return;
    const key = buildVehicleSimRouteKey(v);
    if (this.get(key) !== undefined || this.inFlight.has(key)) return;
    if (this.activeCount >= this.maxConcurrent) return;
    const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (nowPerf - this.lastRequestStartMs < MIN_BG_FETCH_INTERVAL_MS) return;
    this.lastRequestStartMs = nowPerf;

    const controller = new AbortController();
    this.inFlight.set(key, controller);
    this.activeCount++;

    fetch(`${apiHttpBase}/api/vehicles/${encodeURIComponent(v.id)}/route`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? (res.json() as Promise<VehicleRouteDetails>) : null))
      .then((details) => {
        if (controller.signal.aborted) return;
        this.setPath(key, details?.shape, details?.upcomingStops ?? details?.allStops);
        if (details?.shape && details.shape.length >= 2) {
          onLoaded();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          this.setPath(key, null);
        }
      })
      .finally(() => {
        this.inFlight.delete(key);
        this.activeCount = Math.max(0, this.activeCount - 1);
      });
  }

  pruneExcept(activeKeys: Set<string>): void {
    if (this.entries.size <= 220) return;
    const now = Date.now();
    for (const [k, entry] of this.entries) {
      if (entry.expiresAt <= now || !activeKeys.has(k)) {
        this.entries.delete(k);
        if (this.entries.size <= 200) break;
      }
    }
  }

  abortAndClear(): void {
    for (const ctrl of this.inFlight.values()) {
      ctrl.abort();
    }
    this.inFlight.clear();
    this.activeCount = 0;
    this.entries.clear();
  }
}
