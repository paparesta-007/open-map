import {
  haversineMeters,
  type BoundingBox,
  type MapStopPin,
  type RouteLegMode,
  type StopArrivalInfo,
  type StopArrivalsResponse,
  type TripLeg,
  type TripModeFilter,
  type TripOption,
  type TripPlanResponse,
  type TripPlannerPoint,
  type TripSortMode,
  type VehicleType,
} from '@livetracking/shared';
import { apiClient } from '../api';

interface OsrmRouteResult {
  distanceMeters: number;
  durationSec: number;
  shape: Array<[number, number]>;
}

const osrmCache = new Map<string, { ts: number; data: OsrmRouteResult }>();
const shapeCache = new Map<string, { ts: number; shape: Array<[number, number]> }>();
const CACHE_TTL_MS = 5 * 60_000;
const MAX_CACHE_ENTRIES = 60;

function setBoundedCache<T>(map: Map<string, T>, key: string, value: T): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  if (map.size > MAX_CACHE_ENTRIES) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
}

function bboxAround(lat: number, lon: number, radiusMeters: number): BoundingBox {
  const dLat = radiusMeters / 111_320;
  const dLon = radiusMeters / (111_320 * Math.max(0.2, Math.cos((lat * Math.PI) / 180)));
  return {
    minLat: lat - dLat,
    maxLat: lat + dLat,
    minLon: lon - dLon,
    maxLon: lon + dLon,
  };
}

async function fetchOsrmDirect(
  profile: 'foot' | 'bike' | 'driving',
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
  signal?: AbortSignal,
): Promise<OsrmRouteResult> {
  const key = `${profile}:${fromLat.toFixed(4)},${fromLon.toFixed(4)}:${toLat.toFixed(4)},${toLon.toFixed(4)}`;
  const cached = osrmCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
    return cached.data;
  }

  const straightM = haversineMeters(fromLat, fromLon, toLat, toLon);
  const fallbackFactor = profile === 'foot' ? 1.24 : profile === 'bike' ? 1.22 : 1.3;
  const fallbackSpeedMps = profile === 'foot' ? 1.32 : profile === 'bike' ? 4.4 : 11.5;
  const fallback: OsrmRouteResult = {
    distanceMeters: Math.max(30, Math.round(straightM * fallbackFactor)),
    durationSec: Math.max(60, Math.round((straightM * fallbackFactor) / fallbackSpeedMps)),
    shape: [
      [fromLat, fromLon],
      [toLat, toLon],
    ],
  };

  if (signal?.aborted) {
    const abortErr = new Error('Aborted');
    abortErr.name = 'AbortError';
    throw abortErr;
  }

  try {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timeout = setTimeout(() => ctrl.abort(), 2800);
    try {
      const url =
        `https://router.project-osrm.org/route/v1/${profile}/` +
        `${fromLon.toFixed(5)},${fromLat.toFixed(5)};${toLon.toFixed(5)},${toLat.toFixed(5)}` +
        `?overview=simplified&geometries=geojson`;
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) return fallback;
      const json = (await res.json()) as {
        routes?: Array<{
          distance?: number;
          duration?: number;
          geometry?: { coordinates?: Array<[number, number]> };
        }>;
      };
      const best = json.routes?.[0];
      if (!best || !best.distance || !best.duration) return fallback;
      const coords: Array<[number, number]> = (best.geometry?.coordinates ?? []).map(
        ([lon, lat]) => [lat, lon],
      );
      const out: OsrmRouteResult = {
        distanceMeters: Math.round(best.distance),
        durationSec: Math.max(45, Math.round(best.duration)),
        shape: coords.length >= 2 ? coords : fallback.shape,
      };
      setBoundedCache(osrmCache, key, { ts: Date.now(), data: out });
      return out;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  } catch (err) {
    if (signal?.aborted) throw err;
    return fallback;
  }
}

async function getCachedLineShape(feedId: string, line: string): Promise<Array<[number, number]>> {
  const key = `${feedId}:${line}`;
  const cached = shapeCache.get(key);
  if (cached && Date.now() - cached.ts < CACHE_TTL_MS) return cached.shape;
  const shape = await apiClient.getLineShape(feedId, line);
  setBoundedCache(shapeCache, key, { ts: Date.now(), shape });
  return shape;
}

function sliceShapeBetween(
  shape: Array<[number, number]>,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): Array<[number, number]> {
  if (shape.length < 2) {
    return [
      [fromLat, fromLon],
      [toLat, toLon],
    ];
  }
  let idxA = 0;
  let bestA = Infinity;
  let idxB = shape.length - 1;
  let bestB = Infinity;
  for (let i = 0; i < shape.length; i++) {
    const [lat, lon] = shape[i];
    const dA = haversineMeters(lat, lon, fromLat, fromLon);
    if (dA < bestA) {
      bestA = dA;
      idxA = i;
    }
    const dB = haversineMeters(lat, lon, toLat, toLon);
    if (dB < bestB) {
      bestB = dB;
      idxB = i;
    }
  }
  if (bestA > 1500 || bestB > 1500 || idxA === idxB) {
    return [
      [fromLat, fromLon],
      [toLat, toLon],
    ];
  }
  const sliced =
    idxA < idxB
      ? shape.slice(idxA, idxB + 1)
      : shape.slice(idxB, idxA + 1).reverse();
  return sliced.length >= 2
    ? sliced
    : [
        [fromLat, fromLon],
        [toLat, toLon],
      ];
}

function transitSpeedMps(vType: VehicleType): number {
  switch (vType) {
    case 'train':
      return 19.5; // ~70 km/h
    case 'metro':
      return 9.2; // ~33 km/h
    case 'tram':
      return 5.2; // ~18.7 km/h
    default:
      return 5.8; // ~21 km/h bus
  }
}

function makeDirectModeOption(params: {
  id: string;
  mode: RouteLegMode;
  summaryMode: TripOption['modeSummary'];
  title: string;
  from: TripPlannerPoint;
  to: TripPlannerPoint;
  route: OsrmRouteResult;
  nowMs: number;
}): TripOption {
  const { id, mode, summaryMode, title, from, to, route, nowMs } = params;
  const leg: TripLeg = {
    mode,
    fromName: from.name || 'Partenza',
    toName: to.name || 'Arrivo',
    fromLat: from.lat,
    fromLon: from.lon,
    toLat: to.lat,
    toLon: to.lon,
    distanceMeters: route.distanceMeters,
    durationSec: route.durationSec,
    departureMs: nowMs,
    arrivalMs: nowMs + route.durationSec * 1000,
    shape: route.shape,
  };
  const co2Grams =
    mode === 'car' ? Math.round((route.distanceMeters / 1000) * 145) : 0;
  const estimatedCostEur =
    mode === 'car' ? Number(((route.distanceMeters / 1000) * 0.16).toFixed(2)) : 0;

  return {
    id,
    modeSummary: summaryMode,
    modeBucket: 'instant',
    title,
    subtitle: `${(route.distanceMeters / 1000).toFixed(1)} km`,
    totalDurationSec: route.durationSec,
    totalDistanceMeters: route.distanceMeters,
    walkingDistanceMeters: mode === 'walk' ? route.distanceMeters : 0,
    transfers: 0,
    departureMs: nowMs,
    arrivalMs: nowMs + route.durationSec * 1000,
    estimatedCostEur,
    co2Grams,
    tags: mode === 'walk' || mode === 'bike' ? ['greenest', 'cheapest', 'direct'] : ['direct'],
    legs: [leg],
  };
}

/**
 * Computes multimodal A -> B routes directly on the phone:
 * - Walk / Bike / Car via direct client-side OSRM (zero backend routing CPU load)
 * - Direct Transit (Bus / Tram / Metro / Train) assembled locally from lightweight cached stops + arrivals
 */
export async function planTripLocally(opts: {
  from: TripPlannerPoint;
  to: TripPlannerPoint;
  mode: TripModeFilter;
  sort: TripSortMode;
  signal?: AbortSignal;
}): Promise<TripPlanResponse> {
  const { from, to, mode, sort, signal } = opts;
  const nowMs = Date.now();
  const straightMeters = haversineMeters(from.lat, from.lon, to.lat, to.lon);

  const wantTransit = mode === 'all' || mode === 'transit' || mode === 'train';
  const wantWalk = (mode === 'all' && straightMeters <= 7500) || mode === 'walk';
  const wantBike = (mode === 'all' && straightMeters <= 18_000) || mode === 'bike';
  const wantCar = mode === 'all' || mode === 'car';

  const [walkRoute, bikeRoute, carRoute, transitOptions] = await Promise.all([
    wantWalk ? fetchOsrmDirect('foot', from.lat, from.lon, to.lat, to.lon, signal) : Promise.resolve(null),
    wantBike ? fetchOsrmDirect('bike', from.lat, from.lon, to.lat, to.lon, signal) : Promise.resolve(null),
    wantCar ? fetchOsrmDirect('driving', from.lat, from.lon, to.lat, to.lon, signal) : Promise.resolve(null),
    wantTransit
      ? computeLocalTransitOptions({ from, to, straightMeters, onlyTrain: mode === 'train', nowMs, signal })
      : Promise.resolve<TripOption[]>([]),
  ]);

  const options: TripOption[] = [...transitOptions];

  if (carRoute) {
    options.push(
      makeDirectModeOption({
        id: 'local-car',
        mode: 'car',
        summaryMode: 'car',
        title: 'In auto',
        from,
        to,
        route: carRoute,
        nowMs,
      }),
    );
  }
  if (bikeRoute) {
    options.push(
      makeDirectModeOption({
        id: 'local-bike',
        mode: 'bike',
        summaryMode: 'bike',
        title: 'In bicicletta',
        from,
        to,
        route: bikeRoute,
        nowMs,
      }),
    );
  }
  if (walkRoute) {
    options.push(
      makeDirectModeOption({
        id: 'local-walk',
        mode: 'walk',
        summaryMode: 'walk',
        title: 'A piedi',
        from,
        to,
        route: walkRoute,
        nowMs,
      }),
    );
  }

  // Sort locally on phone
  options.sort((a, b) => {
    if (sort === 'fastest') return a.totalDurationSec - b.totalDurationSec;
    if (sort === 'fewest_transfers') {
      return a.transfers - b.transfers || a.totalDurationSec - b.totalDurationSec;
    }
    if (sort === 'cheapest') {
      const costA = typeof a.estimatedCostEur === 'number' ? a.estimatedCostEur : Number.POSITIVE_INFINITY;
      const costB = typeof b.estimatedCostEur === 'number' ? b.estimatedCostEur : Number.POSITIVE_INFINITY;
      return costA - costB || a.totalDurationSec - b.totalDurationSec;
    }
    // 'departure' and 'recommended': scheduled transit first, strictly chronological by departureMs
    const aInstant = a.modeBucket === 'instant' ? 1 : 0;
    const bInstant = b.modeBucket === 'instant' ? 1 : 0;
    if (aInstant !== bInstant) return aInstant - bInstant;
    return (
      (a.departureMs ?? Number.MAX_SAFE_INTEGER) - (b.departureMs ?? Number.MAX_SAFE_INTEGER) ||
      (a.arrivalMs ?? Number.MAX_SAFE_INTEGER) - (b.arrivalMs ?? Number.MAX_SAFE_INTEGER) ||
      a.totalDurationSec - b.totalDurationSec
    );
  });

  const recommendedOptionId = options[0]?.id;

  return {
    from,
    to,
    departureMs: nowMs,
    computedAtMs: nowMs,
    straightDistanceMeters: Math.round(straightMeters),
    recommendedOptionId,
    appliedMode: mode,
    appliedSort: sort,
    options,
  };
}

async function computeLocalTransitOptions(params: {
  from: TripPlannerPoint;
  to: TripPlannerPoint;
  straightMeters: number;
  onlyTrain: boolean;
  nowMs: number;
  signal?: AbortSignal;
}): Promise<TripOption[]> {
  const { from, to, straightMeters, onlyTrain, nowMs, signal } = params;
  if (straightMeters < 180) return [];

  const searchRadius = onlyTrain || straightMeters > 6000 ? 1800 : 750;

  let originStops: MapStopPin[] = [];
  let destStops: MapStopPin[] = [];
  try {
    const [oRes, dRes] = await Promise.all([
      apiClient.getStopsInBounds(bboxAround(from.lat, from.lon, searchRadius), onlyTrain, signal),
      apiClient.getStopsInBounds(bboxAround(to.lat, to.lon, searchRadius), onlyTrain, signal),
    ]);
    originStops = oRes.stops ?? [];
    destStops = dRes.stops ?? [];
  } catch {
    return [];
  }
  if (signal?.aborted) return [];

  const pickClosest = (list: MapStopPin[], lat: number, lon: number, max: number) =>
    list
      .map((s) => ({ s, d: haversineMeters(lat, lon, s.lat, s.lon) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, max);

  const nearOrigin = pickClosest(originStops, from.lat, from.lon, 4);
  const nearDest = pickClosest(destStops, to.lat, to.lon, 4);
  if (nearOrigin.length === 0 || nearDest.length === 0) return [];

  const [originBoards, destBoards] = await Promise.all([
    Promise.all(
      nearOrigin.map(({ s }) =>
        apiClient
          .getStopArrivals(
            s.stopId,
            { feedId: s.feedId, lat: s.lat, lon: s.lon, name: s.stopName, includeSiblings: false },
            signal,
          )
          .catch(() => null),
      ),
    ),
    Promise.all(
      nearDest.map(({ s }) =>
        apiClient
          .getStopArrivals(
            s.stopId,
            { feedId: s.feedId, lat: s.lat, lon: s.lon, name: s.stopName, includeSiblings: false },
            signal,
          )
          .catch(() => null),
      ),
    ),
  ]);
  if (signal?.aborted) return [];

  // Index destination lines -> closest stop serving that line
  const destByLine = new Map<
    string,
    { stop: MapStopPin; walkM: number; board: StopArrivalsResponse }
  >();
  destBoards.forEach((b, idx) => {
    if (!b) return;
    const { s, d } = nearDest[idx];
    const lineKeys = new Set<string>([
      ...(b.lines ?? []),
      ...(b.arrivals ?? []).map((a) => a.line),
    ]);
    for (const raw of lineKeys) {
      const clean = (raw || '').trim().toUpperCase();
      if (!clean || clean === '?') continue;
      const key = `${s.feedId || b.feedId || ''}:${clean}`;
      const existing = destByLine.get(key);
      if (!existing || d < existing.walkM) {
        destByLine.set(key, { stop: s, walkM: d, board: b });
      }
    }
  });

  // Find best direct transit candidates on-device
  const seenLines = new Set<string>();
  const candidates: Array<{
    boardStop: MapStopPin;
    boardWalkM: number;
    alightStop: MapStopPin;
    alightWalkM: number;
    arrival: StopArrivalInfo;
    feedId: string;
  }> = [];

  originBoards.forEach((b, idx) => {
    if (!b) return;
    const { s: boardStop, d: boardWalkM } = nearOrigin[idx];
    const walkToBoardSec = Math.round((boardWalkM * 1.22) / 1.32);

    for (const arr of b.arrivals ?? []) {
      if (arr.isPassed || arr.isCancelled) continue;
      if (onlyTrain && arr.vehicleType !== 'train') continue;
      const clean = (arr.line || '').trim().toUpperCase();
      if (!clean || clean === '?') continue;
      const feedId = arr.source || b.feedId || boardStop.feedId || '';
      const key = `${feedId}:${clean}`;
      if (seenLines.has(key)) continue;

      const destMatch = destByLine.get(key);
      if (!destMatch || destMatch.stop.stopId === boardStop.stopId) continue;

      const depMs = arr.realTimeMs ?? arr.scheduledTimeMs ?? nowMs + walkToBoardSec * 1000 + 180_000;
      if (depMs < nowMs + walkToBoardSec * 1000) continue;

      seenLines.add(key);
      candidates.push({
        boardStop,
        boardWalkM,
        alightStop: destMatch.stop,
        alightWalkM: destMatch.walkM,
        arrival: arr,
        feedId,
      });
    }
  });

  const topCandidates = candidates.slice(0, 4);
  if (topCandidates.length === 0 || signal?.aborted) return [];

  const shapes = await Promise.all(
    topCandidates.map((c) => getCachedLineShape(c.feedId, c.arrival.line).catch(() => [])),
  );
  if (signal?.aborted) return [];

  const out: TripOption[] = [];
  topCandidates.forEach((c, idx) => {
    const walk1M = Math.max(20, Math.round(c.boardWalkM * 1.22));
    const walk1Sec = Math.max(40, Math.round(walk1M / 1.32));
    const walk2M = Math.max(20, Math.round(c.alightWalkM * 1.22));
    const walk2Sec = Math.max(40, Math.round(walk2M / 1.32));

    const transitDistM = Math.max(
      250,
      Math.round(
        haversineMeters(
          c.boardStop.lat,
          c.boardStop.lon,
          c.alightStop.lat,
          c.alightStop.lon,
        ) * 1.18,
      ),
    );
    const transitSec = Math.max(
      90,
      Math.round(transitDistM / transitSpeedMps(c.arrival.vehicleType)),
    );

    const depMs = c.arrival.realTimeMs ?? c.arrival.scheduledTimeMs ?? nowMs + walk1Sec * 1000 + 180_000;
    const waitSec = Math.max(0, Math.round((depMs - nowMs) / 1000) - walk1Sec);
    const totalDurationSec = walk1Sec + waitSec + transitSec + walk2Sec;
    const startMs = Math.max(nowMs, depMs - walk1Sec * 1000);
    const transitArrMs = depMs + transitSec * 1000;
    const endMs = transitArrMs + walk2Sec * 1000;

    const slicedShape = sliceShapeBetween(
      shapes[idx] ?? [],
      c.boardStop.lat,
      c.boardStop.lon,
      c.alightStop.lat,
      c.alightStop.lon,
    );

    const legs: TripLeg[] = [];
    if (walk1M >= 45) {
      legs.push({
        mode: 'walk',
        fromName: from.name || 'Partenza',
        toName: c.boardStop.stopName,
        fromLat: from.lat,
        fromLon: from.lon,
        toLat: c.boardStop.lat,
        toLon: c.boardStop.lon,
        distanceMeters: walk1M,
        durationSec: walk1Sec,
        departureMs: startMs,
        arrivalMs: startMs + walk1Sec * 1000,
        shape: [
          [from.lat, from.lon],
          [c.boardStop.lat, c.boardStop.lon],
        ],
      });
    }

    legs.push({
      mode: 'transit',
      vehicleType: c.arrival.vehicleType,
      fromName: c.boardStop.stopName,
      toName: c.alightStop.stopName,
      fromLat: c.boardStop.lat,
      fromLon: c.boardStop.lon,
      toLat: c.alightStop.lat,
      toLon: c.alightStop.lon,
      distanceMeters: transitDistM,
      durationSec: transitSec,
      departureMs: depMs,
      arrivalMs: transitArrMs,
      line: c.arrival.line,
      operator: c.arrival.operator,
      source: c.feedId,
      headsign: c.arrival.destination,
      delaySec: c.arrival.delaySec,
      isLive: c.arrival.isLive,
      vehicleId: c.arrival.vehicleId,
      tripId: c.arrival.tripId,
      platformLabel: c.arrival.platformLabel,
      shape: slicedShape,
    });

    if (walk2M >= 45) {
      legs.push({
        mode: 'walk',
        fromName: c.alightStop.stopName,
        toName: to.name || 'Arrivo',
        fromLat: c.alightStop.lat,
        fromLon: c.alightStop.lon,
        toLat: to.lat,
        toLon: to.lon,
        distanceMeters: walk2M,
        durationSec: walk2Sec,
        departureMs: transitArrMs,
        arrivalMs: endMs,
        shape: [
          [c.alightStop.lat, c.alightStop.lon],
          [to.lat, to.lon],
        ],
      });
    }

    out.push({
      id: `local-transit-${c.feedId}-${c.arrival.line}-${idx}`,
      modeSummary: c.arrival.vehicleType === 'train' ? 'train' : 'transit',
      modeBucket: 'scheduled',
      title: `Linea ${c.arrival.line}`,
      subtitle: `${c.boardStop.stopName} → ${c.alightStop.stopName}`,
      totalDurationSec,
      totalDistanceMeters: walk1M + transitDistM + walk2M,
      walkingDistanceMeters: walk1M + walk2M,
      transfers: 0,
      departureMs: startMs,
      arrivalMs: endMs,
      estimatedCostEur: c.arrival.vehicleType === 'train' ? undefined : 1.9,
      hasLiveData: Boolean(c.arrival.isLive),
      tags: c.arrival.isLive ? ['live', 'direct'] : ['direct'],
      legs,
    });
  });

  return out;
}
