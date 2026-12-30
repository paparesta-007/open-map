import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import {
  ALL_FEED_DEFINITIONS,
  FEED_COVERAGE_BOXES,
  mapGtfsRouteTypeToVehicleType,
  type TransitFeedConfig,
} from '../config/transitFeeds.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  BoundingBox,
  CoincidenceSummary,
  LineSearchResult,
  LineTimetableDirection,
  LineTimetableResponse,
  LineTimetableStop,
  LineTimetableTrip,
  MapStopPin,
  RouteStopInfo,
  SiblingStopInfo,
  StopArrivalInfo,
  StopArrivalsResponse,
  StopLineBranchStop,
  StopLineShape,
  TransferSyncInfo,
  TransferSyncStatus,
  TripLeg,
  TripOption,
  TripPlannerPoint,
  VehicleMeta,
  VehicleRecord,
  VehicleRouteDetails,
  VehicleType,
} from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';
import {
  buildCompactGtfsIndex,
  computeGtfsPathwayTime,
  computeStationAccessPathway,
  getActiveServiceIdsForDate,
  getActiveServiceIdsWithFallback,
  getExpiredSubscheduleServiceIds,
  getZonedDayInfo,
  parseCsvLine,
  queryStopsInBBoxFromIndex,
  type CompactGtfsIndex,
  type GtfsStopMeta,
} from '../utils/gtfsParser.js';
import {
  extractRailTrainNumber,
  extractRailTrainNumberStructured,
} from '../utils/railTrainNumber.js';
import {
  fetchSelectiveZipEntries,
  streamZipEntryLines,
} from '../utils/zipSelectiveExtractor.js';

export { extractRailTrainNumber, extractRailTrainNumberStructured };
import { FlightEnrichmentService } from './flightEnrichmentService.js';
import { GtfsDiskCache, storageKeyForGtfsUrl } from './gtfsDiskCache.js';
import { GtfsSqliteStore, type SqliteWindowStopDeparture } from './gtfsSqliteStore.js';
import { RouteGeometryService } from './routeGeometryService.js';
import { ShipEnrichmentService } from './shipEnrichmentService.js';
import {
  ViaggiatrenoService,
  type ViaggiatrenoDetailedStatus,
  type ViaggiatrenoTrainHint,
} from './viaggiatrenoService.js';
import { InfomobilityService, type InfomobilityQuery } from './infomobilityService.js';

interface CachedTripUpdateEntry {
  tripId?: string;
  routeId?: string;
  isCancelled?: boolean;
  stopUpdates: Array<{
    stopId: string;
    sequence?: number;
    arrivalTimeMs?: number;
    delaySec?: number;
    isSkipped?: boolean;
  }>;
  delaySec?: number;
}

interface CachedTripUpdatesFeed {
  byTripId: Map<string, CachedTripUpdateEntry>;
  byVehicleId: Map<string, CachedTripUpdateEntry>;
  /** Inverted index: stopId -> list of matching trip entries for O(1) stop board lookup */
  byStopId: Map<string, Array<{ entry: CachedTripUpdateEntry; stopIdx: number }>>;
  fetchedAt: number;
}

const STATIC_TTL_MS = Math.max(
  60_000,
  Number(process.env.GTFS_STATIC_TTL_MS || 30 * 60 * 60 * 1000),
); // 30 hours so daytime clicks never re-download before the 02:00 AM nightly batch
const GTFS_BATCH_HOUR = Math.max(
  0,
  Math.min(23, Number(process.env.GTFS_BATCH_HOUR ?? 2)),
);
const GTFS_BATCH_TIMEZONE = process.env.GTFS_BATCH_TIMEZONE || 'Europe/Rome';
const STOPS_BBOX_CACHE_TTL_MS = 45_000;
const STOP_ARRIVALS_CACHE_TTL_MS = 12_000;
const TRIP_UPDATES_TTL_MS = 20_000;       // 20 seconds
const RESOLVED_TTL_MS = 15_000;           // 15 seconds
const STATIC_GTFS_FILES = [
  'agency.txt',
  'calendar.txt',
  'calendar_dates.txt',
  'routes.txt',
  'stops.txt',
  'trips.txt',
  'shapes.txt',
  'levels.txt',
  'pathways.txt',
];
const PRIORITY_PREWARM_FEED_IDS = [
  'torino-gtt',
  'roma-atac',
  'italia-trenitalia',
  'milano-atm',
  'europa-flixbus',
];

async function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const EARTH_RADIUS_M = 6_371_000;
const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

const OVERLAY_FEED_ALIASES = new Map<string, string>(
  ALL_FEED_DEFINITIONS.filter((d) => Boolean(d.schedule?.overlayFeedId)).map((d) => [
    d.id,
    d.schedule!.overlayFeedId!,
  ]),
);

function bboxesOverlap(a: BoundingBox, b: BoundingBox): boolean {
  return a.minLat <= b.maxLat && a.maxLat >= b.minLat && a.minLon <= b.maxLon && a.maxLon >= b.minLon;
}

function hasCoarseShapeSegments(coords: Array<[number, number]>, maxGapMeters: number): boolean {
  if (coords.length < 2) return true;
  let totalDist = 0;
  let maxSeg = 0;
  for (let i = 1; i < coords.length; i++) {
    const d = haversineDistanceMeters(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    totalDist += d;
    if (d > maxSeg) maxSeg = d;
  }
  const avgSeg = totalDist / (coords.length - 1);
  return maxSeg > maxGapMeters || avgSeg > maxGapMeters * 0.55;
}

function findClosestCoordIndex(
  lat: number,
  lon: number,
  coords: Array<[number, number]>,
): { idx: number; distMeters: number } {
  let bestIdx = -1;
  let bestDist = Infinity;
  for (let i = 0; i < coords.length; i++) {
    const d = haversineDistanceMeters(lat, lon, coords[i][0], coords[i][1]);
    if (d < bestDist) {
      bestDist = d;
      bestIdx = i;
    }
  }
  return { idx: bestIdx, distMeters: bestDist };
}

function normalizeStopName(name: string): string {
  return name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[’'`]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalizes a stop/station name ignoring stop-code prefixes (e.g. "Fermata 39 - PORTA NUOVA"
 * and "Fermata 40 - PORTA NUOVA" both become "porta nuova") so opposite sides of the street collapse cleanly.
 */
function normalizeBasePlaceName(name: string): string {
  return normalizeStopName(
    name
      .replace(/^\s*(?:fermata|stop|staz\.?|stazione)\s*#?\d+\s*[-–:]?\s*/i, '')
      .replace(/^\s*#\d+\s*[-–:]?\s*/i, '')
      .replace(/\s*\((?:dir\.?|bin\.?)[^)]*\)\s*$/i, ''),
  );
}

function expandItalianStopQuery(normQ: string): string {
  return normQ
    .replace(/\bp za\b|\bpzza\b/g, 'piazza')
    .replace(/\bc so\b/g, 'corso')
    .replace(/\bv le\b/g, 'viale')
    .replace(/\bl go\b/g, 'largo')
    .replace(/\bp ta\b/g, 'porta')
    .replace(/\bstaz\b/g, 'stazione')
    .replace(/\bs\b/g, 'san')
    .replace(/\s+/g, ' ')
    .trim();
}

function bigramDiceSimilarity(a: string, b: string): number {
  if (a.length < 2 || b.length < 2) return 0;
  const aBigrams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const bg = a.slice(i, i + 2);
    aBigrams.set(bg, (aBigrams.get(bg) ?? 0) + 1);
  }
  let intersection = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const bg = b.slice(i, i + 2);
    const cnt = aBigrams.get(bg) ?? 0;
    if (cnt > 0) {
      intersection++;
      aBigrams.set(bg, cnt - 1);
    }
  }
  return (2 * intersection) / (a.length + b.length - 2);
}

function sliceShapeBetweenCoords(
  shape: Array<[number, number]>,
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): Array<[number, number]> {
  if (shape.length < 2) return [[fromLat, fromLon], [toLat, toLon]];
  let startIdx = 0;
  let endIdx = shape.length - 1;
  let minStartD = Number.POSITIVE_INFINITY;
  let minEndD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < shape.length; i++) {
    const d1 = haversineDistanceMeters(fromLat, fromLon, shape[i][0], shape[i][1]);
    if (d1 < minStartD) {
      minStartD = d1;
      startIdx = i;
    }
    const d2 = haversineDistanceMeters(toLat, toLon, shape[i][0], shape[i][1]);
    if (d2 < minEndD) {
      minEndD = d2;
      endIdx = i;
    }
  }
  if (minStartD > 1200 || minEndD > 1200) {
    return [[fromLat, fromLon], [toLat, toLon]];
  }
  const sliced =
    startIdx <= endIdx
      ? shape.slice(startIdx, endIdx + 1)
      : shape.slice(endIdx, startIdx + 1).reverse();
  if (sliced.length < 2) return [[fromLat, fromLon], [toLat, toLon]];
  return sliced;
}

function isIntercityCoachFeed(feedId: string, cfg?: TransitFeedConfig): boolean {
  return (
    /flixbus|itabus|marinobus|blablabus|eurolines|regiojet|alsa|ouibus|megabus|sindbad/i.test(feedId) ||
    /flixbus|itabus|marinobus|blablabus/i.test(cfg?.operator ?? '')
  );
}

function normalizeMetroBaseName(name: string): string {
  return normalizeStopName(name)
    .replace(/^(metro|stazione|fermata\s+\d+|m\d+)\s+/g, '')
    .replace(/\s+(metro|m\d+|fs|rf|cap)$/g, '')
    .trim();
}

function isCoordInItaly(lat: number, lon: number): boolean {
  return lat >= 36.4 && lat <= 47.1 && lon >= 6.6 && lon <= 18.6;
}

function matchViaggiatrenoHint(
  hints: Map<string, ViaggiatrenoTrainHint>,
  input: {
    line?: string;
    callsign?: string;
    tripId?: string;
    scheduledTimeMs?: number;
    feedId?: string;
    operator?: string;
  },
): ViaggiatrenoTrainHint | undefined {
  const trainNum = extractRailTrainNumberStructured({
    callsign: input.callsign,
    line: input.line,
    tripId: input.tripId,
  });
  if (!trainNum) return undefined;
  const hint = hints.get(trainNum);
  if (!hint) return undefined;

  if (
    (input.feedId === 'italia-italo' || /italo/i.test(input.operator || '')) &&
    hint.category &&
    !/^(AV|ITA|NTV|ITALO)$/i.test(hint.category)
  ) {
    return undefined;
  }

  if (
    hint.scheduledTimeMs !== undefined &&
    input.scheduledTimeMs !== undefined &&
    Math.abs(hint.scheduledTimeMs - input.scheduledTimeMs) > 35 * 60_000
  ) {
    return undefined;
  }

  return hint;
}

function cleanRailHeadsign(line: string, headsign?: string): string | undefined {
  if (!headsign) return undefined;
  const trimmed = headsign.trim();
  if (/^(FR|FA|FB|IC|ICN|EC|EN|ITALO)$/i.test(line.trim().split(/\s+/)[0])) {
    if (trimmed.includes('/')) {
      const parts = trimmed.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean);
      return parts[0] || trimmed;
    }
  }
  return trimmed;
}

function mergeArrivalDestinationLabels(a?: string, b?: string): string | undefined {
  const cleanA = (a || '').trim();
  const cleanB = (b || '').trim();
  if (!cleanA) return cleanB || undefined;
  if (!cleanB) return cleanA || undefined;
  const normA = normalizeStopName(cleanA);
  const normB = normalizeStopName(cleanB);
  if (normA === normB || normA.includes(normB)) return cleanA;
  if (normB.includes(normA)) return cleanB;
  const parts = Array.from(
    new Set([
      ...cleanA.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean),
      ...cleanB.split(/\s*\/\s*/).map((s) => s.trim()).filter(Boolean),
    ]),
  );
  if (parts.length > 2) return cleanA;
  const combined = parts.join(' / ');
  return combined.length <= 42 ? combined : cleanA;
}

function scoreBoardEntry(a: StopArrivalInfo): number {
  let s = 0;
  if (typeof a.delaySec === 'number' && Math.abs(a.delaySec) >= 30) s += 6;
  if (a.confirmedPlatform) s += 4;
  if (a.vehicleId) s += 4;
  if (a.platformLabel) s += 3;
  if (a.isLive) s += 2;
  if (typeof a.delaySec === 'number') s += 2;
  if (a.origin) s += 1;
  if (a.destination) s += 1;
  return s;
}

function mergeBoardEntryPair(
  existing: StopArrivalInfo,
  incoming: StopArrivalInfo,
  combineDestinations: boolean,
): StopArrivalInfo {
  const preferIncoming = scoreBoardEntry(incoming) > scoreBoardEntry(existing);
  const primary = preferIncoming ? incoming : existing;
  const secondary = preferIncoming ? existing : incoming;
  const rawDest = combineDestinations
    ? mergeArrivalDestinationLabels(existing.destination, incoming.destination)
    : primary.destination || secondary.destination;
  const mergedDest = cleanRailHeadsign(primary.line, rawDest);
  const mergedOrigin = mergeArrivalDestinationLabels(existing.origin, incoming.origin);
  return {
    ...primary,
    tripId: primary.tripId || secondary.tripId,
    vehicleId: primary.vehicleId || secondary.vehicleId,
    platformLabel: primary.platformLabel || secondary.platformLabel,
    scheduledPlatform: primary.scheduledPlatform || secondary.scheduledPlatform,
    confirmedPlatform: primary.confirmedPlatform || secondary.confirmedPlatform,
    isPlatformConfirmed: primary.isPlatformConfirmed ?? secondary.isPlatformConfirmed,
    atPlatform: primary.atPlatform ?? secondary.atPlatform,
    destination: mergedDest,
    origin: mergedOrigin,
    scheduledTimeMs: primary.scheduledTimeMs ?? secondary.scheduledTimeMs,
    realTimeMs: primary.realTimeMs ?? secondary.realTimeMs,
    delaySec: primary.delaySec ?? secondary.delaySec,
    isCancelled: primary.isCancelled || secondary.isCancelled,
    isLive: primary.isLive || secondary.isLive,
    isPassed: primary.isPassed && secondary.isPassed,
    movement: primary.movement || secondary.movement,
  };
}

export function deduplicateStationArrivals(
  arrivals: StopArrivalInfo[],
  isTrainStation: boolean,
): StopArrivalInfo[] {
  const out: StopArrivalInfo[] = [];
  const keyToIdx = new Map<string, { idx: number; allowMergeDest: boolean }>();

  for (const rawItem of arrivals) {
    const item =
      rawItem.vehicleType === 'train' || isTrainStation
        ? { ...rawItem, destination: cleanRailHeadsign(rawItem.line, rawItem.destination) }
        : rawItem;
    const tMs = item.scheduledTimeMs ?? item.realTimeMs;
    const schedMin = typeof tMs === 'number' ? Math.round(tMs / 60_000) : null;
    const mov = item.movement || 'departure';
    const lineKey = item.line.trim().toUpperCase();
    const endpointRaw = mov === 'arrival' ? item.origin || item.destination || '' : item.destination || '';
    const normEnd = normalizeStopName(endpointRaw);
    const normPlat = (item.platformLabel || '').trim().toLowerCase().replace(/\s+/g, '');
    const isRail = item.vehicleType === 'train' || isTrainStation;
    const trainNum = isRail
      ? extractRailTrainNumberStructured({ line: item.line, tripId: item.tripId })
      : undefined;

    const candidateKeys: Array<{ key: string; allowMergeDest: boolean }> = [];
    if (isRail && trainNum) {
      // A rail train number + movement (departure/arrival) uniquely identifies the train at a station
      // across feeds even if two GTFS feeds differ slightly on scheduled minute.
      candidateKeys.push({
        key: `num|${mov}|${item.vehicleType}|${trainNum}`,
        allowMergeDest: false,
      });
    }
    if (schedMin !== null) {
      if (normEnd.length > 0) {
        candidateKeys.push({
          key: `exact|${mov}|${item.vehicleType}|${lineKey}|${schedMin}|${normEnd}`,
          allowMergeDest: false,
        });
      }
      if (isRail && normPlat) {
        candidateKeys.push({
          key: `plat|${mov}|${item.vehicleType}|${lineKey}|${schedMin}|${normPlat}`,
          allowMergeDest: true,
        });
      }
    }

    let matched: { idx: number; allowMergeDest: boolean } | undefined;
    for (const ck of candidateKeys) {
      const hit = keyToIdx.get(ck.key);
      if (hit !== undefined) {
        matched = { idx: hit.idx, allowMergeDest: hit.allowMergeDest || ck.allowMergeDest };
        break;
      }
    }

    if (matched !== undefined) {
      out[matched.idx] = mergeBoardEntryPair(out[matched.idx], item, matched.allowMergeDest);
      for (const ck of candidateKeys) {
        if (!keyToIdx.has(ck.key)) {
          keyToIdx.set(ck.key, { idx: matched.idx, allowMergeDest: ck.allowMergeDest });
        }
      }
    } else {
      const newIdx = out.length;
      out.push(item);
      for (const ck of candidateKeys) {
        keyToIdx.set(ck.key, { idx: newIdx, allowMergeDest: ck.allowMergeDest });
      }
    }
  }

  return out;
}

function formatRomeClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString('it-IT', {
    timeZone: 'Europe/Rome',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function classifyLiveTimingStatus(
  delaySec?: number,
  isCancelled?: boolean,
): 'on_time' | 'delayed' | 'early' | 'cancelled' {
  if (isCancelled) return 'cancelled';
  if (typeof delaySec === 'number') {
    if (delaySec >= 45) return 'delayed';
    if (delaySec <= -45) return 'early';
  }
  return 'on_time';
}

function bearingToItalianLabel(deg: number): string {
  const norm = ((deg % 360) + 360) % 360;
  const dirs = [
    '↑ Dir. Nord',
    '↗ Dir. Nord-Est',
    '→ Dir. Est',
    '↘ Dir. Sud-Est',
    '↓ Dir. Sud',
    '↙ Dir. Sud-Ovest',
    '← Dir. Ovest',
    '↖ Dir. Nord-Ovest',
  ];
  return dirs[Math.round(norm / 45) % 8];
}

function projectPoint(
  latDeg: number,
  lonDeg: number,
  headingDeg: number,
  distanceMeters: number,
): [number, number] {
  const angularDist = distanceMeters / EARTH_RADIUS_M;
  const lat1 = latDeg * DEG_TO_RAD;
  const lon1 = lonDeg * DEG_TO_RAD;
  const brng = headingDeg * DEG_TO_RAD;

  const sinLat1 = Math.sin(lat1);
  const cosLat1 = Math.cos(lat1);
  const sinAd = Math.sin(angularDist);
  const cosAd = Math.cos(angularDist);

  const lat2 = Math.asin(sinLat1 * cosAd + cosLat1 * sinAd * Math.cos(brng));
  const lon2 =
    lon1 + Math.atan2(Math.sin(brng) * sinAd * cosLat1, cosAd - sinLat1 * Math.sin(lat2));

  let wLon = (((lon2 * RAD_TO_DEG + 180) % 360) + 360) % 360 - 180;
  if (wLon === -180 && lon2 > 0) wLon = 180;
  return [lat2 * RAD_TO_DEG, wLon];
}

function setBoundedLru<K, V>(map: Map<K, V>, key: K, value: V, maxSize: number): void {
  if (map.has(key)) {
    map.delete(key);
  } else if (map.size >= maxSize) {
    const oldestKey = map.keys().next().value;
    if (oldestKey !== undefined) {
      map.delete(oldestKey);
    }
  }
  map.set(key, value);
}

function decodeLong(val: unknown): number | undefined {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (
    val &&
    typeof val === 'object' &&
    'toNumber' in val &&
    typeof (val as { toNumber: () => number }).toNumber === 'function'
  ) {
    return (val as { toNumber: () => number }).toNumber();
  }
  if (typeof val === 'string' && val.length > 0) {
    const n = Number(val);
    if (Number.isFinite(n)) return n;
  }
  return undefined;
}

function estimateWalkMetrics(
  fromLat: number,
  fromLon: number,
  toLat: number,
  toLon: number,
): { airMeters: number; distanceMeters: number; durationSec: number } {
  const airM = haversineDistanceMeters(fromLat, fromLon, toLat, toLon);
  if (airM < 18) {
    return { airMeters: Math.round(airM), distanceMeters: 0, durationSec: 0 };
  }
  const distanceMeters = Math.round(airM * 1.24);
  const durationSec = Math.max(45, Math.round(distanceMeters / 1.22) + 15);
  return { airMeters: Math.round(airM), distanceMeters, durationSec };
}

export interface PlatformAccessEstimate {
  extraDurationSec: number;
  extraDistanceM: number;
  source: 'gtfs_pathways' | 'platform_offset' | 'station_heuristic' | 'none';
  note?: string;
}

const MAJOR_RAIL_HUB_RE =
  /\b(PORTA\s*NUOVA|PORTA\s*SUSA|CENTRALE|TERMINI|TIBURTINA|PORTA\s*GARIBALDI|CADORNA|SANTA\s*MARIA\s*NOVELLA|S\.?\s*M\.?\s*N\.?|SANTA\s*LUCIA|S\.?\s*LUCIA|MESTRE|BRIGNOLE|PIAZZA\s*PRINCIPE|P\.?\s*PRINCIPE|CAMPO\s*DI\s*MARTE|ROGOREDO|LAMBRATE|BOVISA|OERLIKON|HAUPTBAHNHOF|HBF|GARE\s+DU\s+NORD|GARE\s+DE\s+LYON|MONTPARNASSE|SAINT-LAZARE)\b/i;

function parseTrackNumber(platformLabel?: string): number | null {
  if (!platformLabel) return null;
  const m = /(\d{1,2})/.exec(platformLabel);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 1 && n <= 40 ? n : null;
}

export function isMajorRailStation(stopName: string, index?: CompactGtfsIndex, stopId?: string): boolean {
  if (MAJOR_RAIL_HUB_RE.test(stopName)) return true;
  if (index && stopId) {
    const sm = index.stops.get(stopId);
    const parent = sm?.parentStation || stopId;
    const entrances = index.stationEntrances?.get(parent);
    if (entrances && entrances.length >= 3) return true;
  }
  return false;
}

/**
 * Estimates realistic indoor access time to reach a platform/track from street entrance
 * or transfer concourse. Uses real GTFS Pathways graph whenever available, falling back
 * strictly to metro/major railway station calibration (never adding fake delays to street stops).
 */
export function estimateStationEndpointAccess(params: {
  index?: CompactGtfsIndex;
  stopId: string;
  stopName: string;
  vehicleType?: VehicleType;
  externalLat: number;
  externalLon: number;
  direction: 'entry' | 'exit';
  platformLabel?: string;
}): PlatformAccessEstimate {
  const { index, stopId, stopName, vehicleType, externalLat, externalLon, direction, platformLabel } = params;
  const pw = computeStationAccessPathway(index, stopId, externalLat, externalLon, direction);
  if (pw && pw.durationSec > 0) {
    const mins = Math.max(1, Math.round(pw.durationSec / 60));
    return {
      extraDurationSec: pw.durationSec,
      extraDistanceM: pw.distanceMeters,
      source: 'gtfs_pathways',
      note: `Accesso banchina ~${mins} min (GTFS Pathways)`,
    };
  }

  if (vehicleType === 'metro') {
    return {
      extraDurationSec: 75,
      extraDistanceM: 45,
      source: 'station_heuristic',
      note: 'Incluso ~1 min ingresso banchina metro',
    };
  }

  if (vehicleType === 'train') {
    const sm = index?.stops.get(stopId);
    const track = parseTrackNumber(platformLabel ?? sm?.platformCode);
    const major = isMajorRailStation(stopName, index, stopId);
    if (major) {
      const sec = track !== null ? 80 + Math.min(130, Math.max(0, track - 1) * 7) : 95;
      const mins = Math.max(1, Math.round(sec / 60));
      return {
        extraDurationSec: sec,
        extraDistanceM: Math.round(sec * 1.1),
        source: 'station_heuristic',
        note:
          track !== null
            ? `Inclusi ~${mins} min accesso Bin. ${track}`
            : `Inclusi ~${mins} min atrio-binario`,
      };
    }
    // Minor regional station: conservative 30s forecourt-to-platform buffer
    return {
      extraDurationSec: 30,
      extraDistanceM: 25,
      source: 'station_heuristic',
    };
  }

  return { extraDurationSec: 0, extraDistanceM: 0, source: 'none' };
}

/**
 * Estimates indoor transfer walk time between two stops/platforms (e.g. rail->rail tracks
 * or metro/bus->rail station concourse), preferring GTFS Pathways when both stops share a feed graph.
 */
export function estimateTransferPlatformAccess(params: {
  fromIndex?: CompactGtfsIndex;
  toIndex?: CompactGtfsIndex;
  fromStopId: string;
  toStopId: string;
  fromName: string;
  toName: string;
  fromLat: number;
  fromLon: number;
  toLat: number;
  toLon: number;
  fromType?: VehicleType;
  toType?: VehicleType;
  sameFeed: boolean;
  fromPlatformLabel?: string;
  toPlatformLabel?: string;
}): PlatformAccessEstimate {
  const {
    fromIndex,
    toIndex,
    fromStopId,
    toStopId,
    fromName,
    toName,
    fromLat,
    fromLon,
    toLat,
    toLon,
    fromType,
    toType,
    sameFeed,
    fromPlatformLabel,
    toPlatformLabel,
  } = params;

  if (sameFeed && fromIndex?.pathways && fromStopId !== toStopId) {
    const pw = computeGtfsPathwayTime(fromIndex, fromStopId, toStopId);
    if (pw && pw.durationSec > 0) {
      const mins = Math.max(1, Math.round(pw.durationSec / 60));
      return {
        extraDurationSec: pw.durationSec,
        extraDistanceM: pw.distanceMeters,
        source: 'gtfs_pathways',
        note: `Cambio interno ~${mins} min (GTFS Pathways)`,
      };
    }
  }

  // Rail -> Rail inside the same station or complex
  if (fromType === 'train' && toType === 'train') {
    const trackA = parseTrackNumber(fromPlatformLabel ?? fromIndex?.stops.get(fromStopId)?.platformCode);
    const trackB = parseTrackNumber(toPlatformLabel ?? toIndex?.stops.get(toStopId)?.platformCode);
    if (trackA !== null && trackB !== null) {
      const sec = trackA === trackB ? 20 : 65 + Math.min(175, Math.abs(trackA - trackB) * 10);
      const mins = Math.max(1, Math.round(sec / 60));
      return {
        extraDurationSec: sec,
        extraDistanceM: Math.round(sec * 1.15),
        source: 'station_heuristic',
        note: trackA === trackB ? 'Stesso binario' : `Sottopasso Bin. ${trackA} → ${trackB} (~${mins} min)`,
      };
    }
    const major =
      isMajorRailStation(fromName, fromIndex, fromStopId) ||
      isMajorRailStation(toName, toIndex, toStopId);
    const sec = major ? 280 : 75;
    return {
      extraDurationSec: sec,
      extraDistanceM: Math.round(sec * 1.1),
      source: 'station_heuristic',
      note: major ? `Cambio binario in grande stazione (~${Math.round(sec / 60)} min)` : 'Cambio binario',
    };
  }

  // Surface / Metro <-> Rail or Surface <-> Metro: combine exit + entry access
  const exitAcc = estimateStationEndpointAccess({
    index: fromIndex,
    stopId: fromStopId,
    stopName: fromName,
    vehicleType: fromType,
    externalLat: toLat,
    externalLon: toLon,
    direction: 'exit',
    platformLabel: fromPlatformLabel,
  });
  const entryAcc = estimateStationEndpointAccess({
    index: toIndex,
    stopId: toStopId,
    stopName: toName,
    vehicleType: toType,
    externalLat: fromLat,
    externalLon: fromLon,
    direction: 'entry',
    platformLabel: toPlatformLabel,
  });

  const extraDurationSec = exitAcc.extraDurationSec + entryAcc.extraDurationSec;
  const extraDistanceM = exitAcc.extraDistanceM + entryAcc.extraDistanceM;
  if (extraDurationSec <= 0) {
    return { extraDurationSec: 0, extraDistanceM: 0, source: 'none' };
  }
  const source =
    exitAcc.source === 'gtfs_pathways' || entryAcc.source === 'gtfs_pathways'
      ? 'gtfs_pathways'
      : 'station_heuristic';
  const notes = [exitAcc.note, entryAcc.note].filter(Boolean);
  return {
    extraDurationSec,
    extraDistanceM,
    source,
    note: notes.length > 0 ? notes.join(' · ') : undefined,
  };
}

export type LiveRouteProvider = (
  vehicle: VehicleRecord,
  trail: Array<[number, number]>,
) => VehicleRouteDetails | null | Promise<VehicleRouteDetails | null>;

export type ScheduledStopProvider = (
  stopId: string,
  feedId: string,
  nowMs: number,
) => StopArrivalInfo[];

export interface ScheduledTripStopTime {
  stopId: string;
  sequence: number;
  arrivalSec?: number;
}

export type ScheduledTripStopTimesProvider = (
  tripId: string,
  feedId: string,
) => ScheduledTripStopTime[] | null | undefined;

interface StaticStopTimeEntry {
  stopId: string;
  sequence: number;
  arrivalSec?: number;
}

interface StaticStopArrivalEntry {
  sec: number;
  seq?: number;
}

function parseGtfsClockToSeconds(rawTime: string): number | undefined {
  const m = rawTime.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

export class RouteService {
  private readonly store: InMemorySpatialStore;
  private readonly feedsById = new Map<string, TransitFeedConfig>();
  private readonly liveProviders = new Map<string, LiveRouteProvider>();
  private readonly scheduledStopProviders = new Map<string, ScheduledStopProvider>();
  private readonly scheduledTripProviders = new Map<string, ScheduledTripStopTimesProvider>();

  private readonly staticCache = new Map<string, CompactGtfsIndex>();
  private readonly lazyIndexCache = new Map<string, { idx: CompactGtfsIndex; createdAt: number }>();
  private readonly activeServiceCache = new Map<
    string,
    { active: Set<string> | null; expired: Set<string> | null; expiresAt: number }
  >();
  private readonly tripUpdatesCache = new Map<string, CachedTripUpdatesFeed>();
  private readonly tripStopTimesCache = new Map<string, StaticStopTimeEntry[]>();
  private readonly stopScheduleCache = new Map<
    string,
    { createdAt: number; byTrip: Map<string, StaticStopArrivalEntry> }
  >();
  private readonly resolvedCache = new Map<
    string,
    { data: VehicleRouteDetails; expiresAt: number }
  >();
  private readonly stopsBBoxCache = new Map<
    string,
    { data: MapStopPin[]; truncated: boolean; expiresAt: number }
  >();
  private readonly viewportPrewarmAt = new Map<string, number>();
  private readonly stopArrivalsResponseCache = new Map<
    string,
    { data: StopArrivalsResponse; expiresAt: number }
  >();
  private readonly inFlightStopArrivals = new Map<string, Promise<StopArrivalsResponse>>();
  private readonly staticCacheLoadedAt = new Map<string, number>();
  private readonly tripVehicleSnapshotCache = new Map<
    string,
    { vehicle: VehicleRecord; expiresAt: number }
  >();

  private readonly inFlightStatic = new Map<string, Promise<CompactGtfsIndex | null>>();
  private readonly inFlightTripUpdates = new Map<string, Promise<CachedTripUpdatesFeed | null>>();
  private readonly inFlightStopTimes = new Map<string, Promise<StaticStopTimeEntry[]>>();
  private readonly inFlightStopSchedule = new Map<
    string,
    Promise<Map<string, Map<string, StaticStopArrivalEntry>>>
  >();
  private readonly stopTypeOverrides = new Map<string, Map<string, VehicleType>>();
  private readonly inFlightMetroStops = new Map<string, Promise<void>>();

  private readonly maxStaticFeeds: number;
  private readonly flightEnrichment: FlightEnrichmentService;
  private readonly shipEnrichment: ShipEnrichmentService;
  private readonly routeGeometry: RouteGeometryService;
  private readonly viaggiatreno: ViaggiatrenoService;
  private readonly infomobility: InfomobilityService;
  private readonly diskCache: GtfsDiskCache;
  private readonly sqliteStore: GtfsSqliteStore;
  private readonly allowViaggiatreno: boolean;
  private readonly allowNetworkGeometry: boolean;
  private backgroundRefreshTimer: NodeJS.Timeout | null = null;
  private nightlyBatchRunning = false;
  private lastNightlyBatchDateKey: string | null = null;
  private readonly warmingBBoxFeeds = new Map<string, number>();

  constructor(
    store: InMemorySpatialStore,
    feeds: TransitFeedConfig[],
    options?: {
      maxStaticFeeds?: number;
      flightEnrichment?: FlightEnrichmentService;
      shipEnrichment?: ShipEnrichmentService;
      routeGeometry?: RouteGeometryService;
      viaggiatreno?: ViaggiatrenoService;
      diskCache?: GtfsDiskCache;
    },
  ) {
    this.store = store;
    const rawMaxStatic =
      process.env.GTFS_MAX_STATIC_FEEDS !== undefined
        ? Number(process.env.GTFS_MAX_STATIC_FEEDS)
        : 20;
    this.maxStaticFeeds =
      options?.maxStaticFeeds ??
      (Number.isFinite(rawMaxStatic) ? Math.max(1, rawMaxStatic) : 20);
    this.flightEnrichment = options?.flightEnrichment ?? new FlightEnrichmentService();
    this.shipEnrichment = options?.shipEnrichment ?? new ShipEnrichmentService();
    this.routeGeometry = options?.routeGeometry ?? new RouteGeometryService();
    this.viaggiatreno = options?.viaggiatreno ?? new ViaggiatrenoService();
    this.infomobility = new InfomobilityService();
    const sqliteEnabled = process.env.GTFS_SQLITE_ENABLED !== 'false' && !process.env.VITEST;
    this.diskCache =
      options?.diskCache ?? new GtfsDiskCache({ ramBucketCacheEnabled: !sqliteEnabled });
    this.sqliteStore = new GtfsSqliteStore({
      enabled: this.diskCache.enabled && sqliteEnabled,
    });
    this.allowViaggiatreno = Boolean(options?.viaggiatreno) || !process.env.VITEST;
    this.allowNetworkGeometry = Boolean(options?.routeGeometry) || !process.env.VITEST;
    this.registerFeeds(feeds);
  }

  /**
   * Aligns GTFS stop order & shape to ViaggiaTreno's authoritative live trip direction
   * (reversing inverted GTFS trips like FOSSANO↔CIRIÈ or PERUGIA↔TORINO) and overlays
   * live scheduled/actual times, delays, platforms, and exact next-stop index.
   */
  private applyViaggiatrenoEnrichment(
    allStops: RouteStopInfo[],
    shape: Array<[number, number]>,
    nextIdx: number,
    vtStatus: ViaggiatrenoDetailedStatus,
  ): { nextIdx: number; reversed: boolean; matched: boolean } {
    if (!vtStatus.stops || vtStatus.stops.length === 0 || allStops.length === 0) {
      return { nextIdx, reversed: false, matched: false };
    }

    const vtByNorm = new Map<string, { idx: number; stop: ViaggiatrenoDetailedStatus['stops'][number] }>();
    vtStatus.stops.forEach((vs, idx) => {
      const k = normalizeStopName(vs.name);
      if (k && !vtByNorm.has(k)) vtByNorm.set(k, { idx, stop: vs });
    });

    const findVtMatch = (stopName: string) => {
      const ns = normalizeStopName(stopName);
      if (!ns) return undefined;
      const direct = vtByNorm.get(ns);
      if (direct) return direct;
      if (ns.length >= 4) {
        for (const [k, v] of vtByNorm) {
          if (k.startsWith(`${ns} `) || ns.startsWith(`${k} `) || k.includes(ns) || ns.includes(k)) {
            return v;
          }
        }
      }
      return undefined;
    };

    // Detect inverted stop list compared to ViaggiaTreno's real origin → destination order.
    // Guard: if fewer than 2 stops match, this VT entry is a different train sharing the same number
    // (e.g. Trenord Como-Milano 2120 vs Trenitalia Torino-Genova 2120) — bail out without mutating.
    const matchedIndices: number[] = [];
    for (const s of allStops) {
      const m = findVtMatch(s.name);
      if (m) matchedIndices.push(m.idx);
    }
    if (
      (allStops.length >= 2 && matchedIndices.length < 2) ||
      (allStops.length === 1 && matchedIndices.length < 1)
    ) {
      return { nextIdx, reversed: false, matched: false };
    }
    let reversed = false;
    if (matchedIndices.length >= 2 && matchedIndices[0] > matchedIndices[matchedIndices.length - 1]) {
      allStops.reverse();
      allStops.forEach((s, i) => {
        s.sequence = i + 1;
      });
      if (shape.length >= 2) {
        shape.reverse();
      }
      reversed = true;
    }

    const trainDelaySec = vtStatus.delaySec;
    for (const s of allStops) {
      const matched = findVtMatch(s.name);
      if (!matched) {
        // If we reversed the trip, clear stale opposite-direction GTFS times on unmatched stops
        if (reversed) {
          s.scheduledTimeMs = undefined;
          s.realTimeMs = undefined;
          s.arrivalTimeMs = undefined;
          s.scheduledArrivalMs = undefined;
          s.realArrivalMs = undefined;
          s.scheduledDepartureMs = undefined;
          s.realDepartureMs = undefined;
        }
        continue;
      }
      const hit = matched.stop;
      const isUpcomingLiveStop = hit.realArrivalMs === undefined && hit.realDepartureMs === undefined && hit.realTimeMs === undefined;
      const effDelaySec =
        isUpcomingLiveStop && (!hit.delaySec || hit.delaySec === 0) && trainDelaySec && trainDelaySec !== 0
          ? trainDelaySec
          : hit.delaySec ?? trainDelaySec;
      if (effDelaySec !== undefined) s.delaySec = effDelaySec;
      if (hit.scheduledTimeMs !== undefined) {
        s.scheduledTimeMs = hit.scheduledTimeMs;
      }
      if (hit.realTimeMs !== undefined) {
        s.realTimeMs = hit.realTimeMs;
        s.arrivalTimeMs = hit.realTimeMs;
      } else if (hit.scheduledTimeMs !== undefined) {
        const predicted = hit.scheduledTimeMs + (effDelaySec ?? 0) * 1000;
        s.realTimeMs = predicted;
        s.arrivalTimeMs = predicted;
      }
      if (hit.scheduledArrivalMs !== undefined) {
        s.scheduledArrivalMs = hit.scheduledArrivalMs;
        s.realArrivalMs =
          hit.realArrivalMs ?? hit.scheduledArrivalMs + (effDelaySec ?? 0) * 1000;
      } else if (hit.realArrivalMs !== undefined) {
        s.realArrivalMs = hit.realArrivalMs;
      }
      if (hit.scheduledDepartureMs !== undefined) {
        s.scheduledDepartureMs = hit.scheduledDepartureMs;
        s.realDepartureMs =
          hit.realDepartureMs ?? hit.scheduledDepartureMs + (effDelaySec ?? 0) * 1000;
      } else if (hit.realDepartureMs !== undefined) {
        s.realDepartureMs = hit.realDepartureMs;
      }
      if (hit.confirmedPlatform) {
        s.confirmedPlatform = hit.confirmedPlatform;
        s.platformLabel = hit.confirmedPlatform;
        s.isPlatformConfirmed = true;
      }
      if (hit.scheduledPlatform) {
        s.scheduledPlatform = hit.scheduledPlatform;
        if (!s.confirmedPlatform) {
          s.platformLabel = hit.scheduledPlatform;
          s.isPlatformConfirmed = false;
        }
      } else if (hit.platform) {
        const p = /^bin/i.test(hit.platform) ? hit.platform : `Bin. ${hit.platform}`;
        s.platformLabel = p;
        s.isPlatformConfirmed = hit.isPlatformConfirmed ?? true;
      }
    }

    // Recompute nextIdx authoritatively from ViaggiaTreno's last detected beacon or live times
    let updatedNextIdx = nextIdx;
    if (vtStatus.arrived) {
      updatedNextIdx = allStops.length;
    } else if (vtStatus.lastDetectedStopName) {
      const lastNorm = normalizeStopName(vtStatus.lastDetectedStopName);
      const lastIdx = allStops.findIndex((s) => {
        const ns = normalizeStopName(s.name);
        return (
          ns === lastNorm ||
          (lastNorm.length >= 4 && (ns.startsWith(`${lastNorm} `) || lastNorm.startsWith(`${ns} `)))
        );
      });
      if (lastIdx >= 0) {
        updatedNextIdx = Math.min(allStops.length - 1, lastIdx + 1);
      }
    } else if (reversed) {
      const nowMs = Date.now();
      const idxByTime = allStops.findIndex((s) => {
        const t = s.realTimeMs ?? s.scheduledTimeMs;
        return t !== undefined && t >= nowMs - 60_000;
      });
      updatedNextIdx = idxByTime >= 0 ? idxByTime : 0;
    }

    allStops.forEach((s, i) => {
      s.isPassed = i < updatedNextIdx;
      s.isNext = i === updatedNextIdx;
    });

    return { nextIdx: updatedNextIdx, reversed, matched: true };
  }

  getInfomobilitySources() {
    return this.infomobility.getSources();
  }

  async getInfomobilityAlerts(query: InfomobilityQuery, limit = 6) {
    return this.infomobility.getAlertsForService(query, limit);
  }

  /**
   * Direct live lookup of an Italian rail train by number (e.g. "26912", "REG 26973", "FR 9514").
   */
  async searchTrainByNumber(query: string) {
    if (!this.allowViaggiatreno) return [];
    const cleaned = query.trim().match(/^(?:REG|RV|SFM\d*|FR|FA|FB|ICN?|EC|EN|TGV|IT|ITALO|TRENO)?\s*(\d{1,6})$/i);
    if (!cleaned?.[1]) return [];
    const num = cleaned[1];
    const status = await this.viaggiatreno.getTrainStatusByNumber(num).catch(() => null);
    if (!status) return [];
    const lineLabel = status.category ? `${status.category} ${status.trainNumber}` : status.trainNumber;
    return [
      {
        trainNumber: status.trainNumber,
        category: status.category,
        line: lineLabel,
        origin: status.origin,
        originCode: status.originCode,
        departureEpochMs: status.departureEpochMs,
        destination: status.destination,
        delaySec: status.delaySec,
        cancelled: Boolean(status.cancelled),
        arrived: Boolean(status.arrived),
        anomalyType: status.anomalyType,
        officialNotice: status.officialNotice,
        viaggiatrenoUrl: status.viaggiatrenoUrl,
        smartCaringNotices: status.smartCaringNotices,
        feedId: 'italia-trenitalia',
        tripId: `vt:${status.trainNumber}`,
      },
    ];
  }

  /**
   * Pre-warms and indexes static GTFS feeds on disk (and priority feeds in memory)
   * with bounded concurrency so the first vehicle or stop click is near-instant.
   */
  async prewarmFeeds(feedIds?: string[], concurrency = 1): Promise<void> {
    if (!this.diskCache.enabled) return;

    // Clean up any legacy uncompressed static/*.txt or stale .tmp_* folders left from older builds
    void this.diskCache.cleanupObsoleteFiles().catch(() => undefined);

    const envList = process.env.GTFS_PREWARM_FEEDS
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const explicitIds = feedIds ?? (envList && envList.length > 0 ? envList : undefined);

    const prioritySet = new Set(PRIORITY_PREWARM_FEED_IDS);
    const targets: TransitFeedConfig[] = [];

    const prewarmAll = process.env.GTFS_PREWARM_ALL === 'true';

    if (explicitIds) {
      for (const id of explicitIds) {
        const cfg = this.feedsById.get(id);
        if (cfg?.staticGtfsUrl && !cfg.staticGtfsUrl.startsWith('http://localhost')) {
          targets.push(cfg);
        }
      }
    } else if (prewarmAll) {
      for (const cfg of this.feedsById.values()) {
        if (!cfg.staticGtfsUrl || cfg.staticGtfsUrl.startsWith('http://localhost')) continue;
        targets.push(cfg);
      }
      targets.sort((a, b) => {
        const aPrio = prioritySet.has(a.id) ? 0 : a.country === 'IT' ? 1 : 2;
        const bPrio = prioritySet.has(b.id) ? 0 : b.country === 'IT' ? 1 : 2;
        return aPrio - bPrio;
      });
    } else {
      // VM-friendly default: only prewarm priority feeds at startup; all other cities load on-demand
      for (const id of PRIORITY_PREWARM_FEED_IDS) {
        const cfg = this.feedsById.get(id);
        if (cfg?.staticGtfsUrl && !cfg.staticGtfsUrl.startsWith('http://localhost')) {
          targets.push(cfg);
        }
      }
    }

    if (targets.length === 0) return;

    const workerCount = Math.max(1, Math.min(concurrency, targets.length));
    let cursor = 0;

    const runOne = async (cfg: TransitFeedConfig) => {
      try {
        if (this.sqliteStore.enabled) {
          if (!this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) {
            let built = await this.diskCache.loadCompiledIndex(
              cfg.id,
              cfg.staticGtfsUrl!,
              cfg.headers ?? {},
            );
            if (!built) {
              let files = await this.diskCache.loadStaticFiles(
                cfg.id,
                cfg.staticGtfsUrl!,
                STATIC_GTFS_FILES,
                cfg.headers ?? {},
              );
              if (!files) {
                files = await fetchSelectiveZipEntries(
                  cfg.staticGtfsUrl!,
                  STATIC_GTFS_FILES,
                  cfg.headers ?? {},
                  45_000,
                );
              }
              if (files.size > 0) {
                built = buildCompactGtfsIndex(files);
              }
            }
            if (built && built.stops.size > 0 && built.trips.size > 0) {
              await this.sqliteStore.saveCompactIndex(cfg.id, cfg.staticGtfsUrl!, built);
              void this.diskCache.enforceDiskBudget(storageKeyForGtfsUrl(cfg.staticGtfsUrl!));
            }
          }
          if (this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) {
            await this.sqliteStore.ensureStopTimesIndexed(
              cfg.id,
              cfg.staticGtfsUrl!,
              cfg.headers ?? {},
            );
            void this.diskCache.enforceDiskBudget(storageKeyForGtfsUrl(cfg.staticGtfsUrl!));
          }
          return;
        }

        const warmInRam = Boolean(explicitIds && explicitIds.length <= 4) || prioritySet.has(cfg.id);
        if (warmInRam) {
          await this.loadStaticIndex(cfg);
        } else {
          const compiled = await this.diskCache.loadCompiledIndex(
            cfg.id,
            cfg.staticGtfsUrl!,
            cfg.headers ?? {},
          );
          if (!compiled) {
            let files = await this.diskCache.loadStaticFiles(
              cfg.id,
              cfg.staticGtfsUrl!,
              STATIC_GTFS_FILES,
              cfg.headers ?? {},
            );
            if (!files) {
              files = await fetchSelectiveZipEntries(
                cfg.staticGtfsUrl!,
                STATIC_GTFS_FILES,
                cfg.headers ?? {},
                22_000,
              );
            }
            if (files.size > 0) {
              const built = buildCompactGtfsIndex(files);
              await this.diskCache.saveCompiledIndex(
                cfg.id,
                cfg.staticGtfsUrl!,
                built,
                cfg.headers ?? {},
              );
            }
          }
        }
        await this.ensureDiskStopTimes(cfg);
      } catch {
        // Non-fatal: individual feed pre-warm failure never aborts others
      }
    };

    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (cursor < targets.length) {
          const next = targets[cursor++];
          if (next) await runOne(next);
        }
      }),
    );
  }

  /**
   * Nightly 02:00 AM GTFS batch job:
   * Sequentially (concurrency = 1, safe for 1 GiB VMs) downloads fresh static GTFS feeds,
   * atomically replaces compiled index.v8.gz and compressed .tsv.gz stop_times buckets,
   * evicts stale RAM entries, and deletes obsolete/temporary files from disk.
   */
  async runNightlyGtfsBatch(feedIds?: string[]): Promise<{
    refreshed: number;
    failed: number;
    cleanedFiles: number;
  }> {
    if (!this.diskCache.enabled || this.nightlyBatchRunning) {
      return { refreshed: 0, failed: 0, cleanedFiles: 0 };
    }
    this.nightlyBatchRunning = true;
    let refreshed = 0;
    let failed = 0;
    let cleanedFiles = 0;

    try {
      const prioritySet = new Set(PRIORITY_PREWARM_FEED_IDS);
      const refreshAll = process.env.GTFS_NIGHTLY_ALL === 'true';
      const seenUrls = new Set<string>();
      const targets: TransitFeedConfig[] = [];

      const candidates: TransitFeedConfig[] = [];
      if (feedIds && feedIds.length > 0) {
        for (const id of feedIds) {
          const cfg = this.feedsById.get(id);
          if (cfg) candidates.push(cfg);
        }
      } else {
        for (const cfg of this.feedsById.values()) {
          if (refreshAll || prioritySet.has(cfg.id) || cfg.country === 'IT') {
            candidates.push(cfg);
          }
        }
        candidates.sort((a, b) => {
          const aPrio = prioritySet.has(a.id) ? 0 : a.country === 'IT' ? 1 : 2;
          const bPrio = prioritySet.has(b.id) ? 0 : b.country === 'IT' ? 1 : 2;
          return aPrio - bPrio;
        });
      }

      for (const cfg of candidates) {
        if (!cfg.staticGtfsUrl || cfg.staticGtfsUrl.startsWith('http://localhost')) continue;
        if (seenUrls.has(cfg.staticGtfsUrl)) continue;
        seenUrls.add(cfg.staticGtfsUrl);
        targets.push(cfg);
      }

      console.log(
        `[RouteService] Avvio batch notturno GTFS (${targets.length} feed, sequenziale)...`,
      );

      for (const cfg of targets) {
        try {
          const files = await fetchSelectiveZipEntries(
            cfg.staticGtfsUrl!,
            STATIC_GTFS_FILES,
            cfg.headers ?? {},
            35_000,
          );
          if (files.size > 0) {
            const built = buildCompactGtfsIndex(files);
            if (built.stops.size === 0 || built.trips.size === 0) {
              failed++;
            } else if (this.sqliteStore.enabled) {
              await this.sqliteStore.saveCompactIndex(cfg.id, cfg.staticGtfsUrl!, built, {
                forceResetStopTimes: true,
              });
              await this.sqliteStore.ensureStopTimesIndexed(
                cfg.id,
                cfg.staticGtfsUrl!,
                cfg.headers ?? {},
                true,
              );
              void this.diskCache.enforceDiskBudget(storageKeyForGtfsUrl(cfg.staticGtfsUrl!));
            } else {
              await this.diskCache.saveCompiledIndex(
                cfg.id,
                cfg.staticGtfsUrl!,
                built,
                cfg.headers ?? {},
              );
              // Rebuild stop_times .tsv.gz buckets atomically and drop previous ones
              await this.diskCache.ensureStopTimesIndexed(
                cfg.id,
                cfg.staticGtfsUrl!,
                cfg.headers ?? {},
                true,
              );
            }

            // Evict stale RAM caches for this feed
            if (built.stops.size > 0 && built.trips.size > 0) {
              if (!this.sqliteStore.enabled && prioritySet.has(cfg.id) && this.staticCache.size < this.maxStaticFeeds) {
                setBoundedLru(this.staticCache, cfg.id, built, this.maxStaticFeeds);
              } else {
                this.staticCache.delete(cfg.id);
              }
              this.lazyIndexCache.delete(cfg.id);
              for (const key of Array.from(this.activeServiceCache.keys())) {
                if (key.startsWith(`${cfg.id}|`)) this.activeServiceCache.delete(key);
              }
              for (const key of this.stopScheduleCache.keys()) {
                if (key.startsWith(`${cfg.id}:`)) this.stopScheduleCache.delete(key);
              }
              for (const key of this.tripStopTimesCache.keys()) {
                if (key.startsWith(`${cfg.id}:`)) this.tripStopTimesCache.delete(key);
              }
              refreshed++;
            }
          } else {
            failed++;
          }
        } catch {
          failed++;
        }

        // Yield between feeds so GC & live HTTP/WS requests stay snappy on 1 GiB VMs
        await new Promise((resolve) => setTimeout(resolve, 250));
      }

      this.resolvedCache.clear();
      this.stopsBBoxCache.clear();
      this.stopArrivalsResponseCache.clear();

      cleanedFiles = await this.diskCache.cleanupObsoleteFiles();
      await this.diskCache.enforceDiskBudget();

      console.log(
        `[RouteService] Batch notturno GTFS completato: ${refreshed} aggiornati, ${failed} falliti, ${cleanedFiles} file/cartelle obsoleti eliminati`,
      );
      return { refreshed, failed, cleanedFiles };
    } finally {
      this.nightlyBatchRunning = false;
    }
  }

  private getCurrentBatchSlot(): { dateKey: string; hour: number } {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: GTFS_BATCH_TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hour12: false,
    }).formatToParts(new Date());
    const map = new Map(parts.map((p) => [p.type, p.value]));
    const dateKey = `${map.get('year') ?? '0000'}-${map.get('month') ?? '01'}-${map.get('day') ?? '01'}`;
    const rawHour = Number(map.get('hour') ?? '0');
    return { dateKey, hour: rawHour === 24 ? 0 : rawHour };
  }

  startBackgroundCacheRefresh(): void {
    if (!this.diskCache.enabled || this.backgroundRefreshTimer) return;
    if (process.env.GTFS_EXTERNAL_CRON === 'true') return;
    // Check every 5 minutes against Europe/Rome local clock so DST changes never drift the 02:00 AM batch
    const checkAndRun = () => {
      const { dateKey, hour } = this.getCurrentBatchSlot();
      if (hour === GTFS_BATCH_HOUR && this.lastNightlyBatchDateKey !== dateKey) {
        this.lastNightlyBatchDateKey = dateKey;
        void this.runNightlyGtfsBatch();
      }
    };
    this.backgroundRefreshTimer = setInterval(checkAndRun, 5 * 60 * 1000);
    this.backgroundRefreshTimer.unref();
  }

  stopBackgroundCacheRefresh(): void {
    if (this.backgroundRefreshTimer) {
      clearInterval(this.backgroundRefreshTimer);
      this.backgroundRefreshTimer = null;
    }
  }

  /**
   * Background-warms missing static GTFS feeds for a city when a user pans into its viewport,
   * eliminating the cold-start wait when clicking the first vehicle or stop in a newly visited city.
   */
  warmFeedsForBBox(bbox: BoundingBox): void {
    if (!this.diskCache.enabled) return;
    const now = Date.now();
    const candidates = this.discoverFeedsForBBox(bbox);
    const missing: string[] = [];

    for (const fid of candidates) {
      const cfg = this.feedsById.get(fid);
      if (!cfg?.staticGtfsUrl || cfg.staticGtfsUrl.startsWith('http://localhost')) continue;
      if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(fid, cfg.staticGtfsUrl)) continue;
      if (this.staticCache.has(fid)) continue;
      const lastAttempt = this.warmingBBoxFeeds.get(fid);
      if (lastAttempt !== undefined && now - lastAttempt < 5 * 60_000) continue;
      this.warmingBBoxFeeds.set(fid, now);
      missing.push(fid);
    }

    if (this.warmingBBoxFeeds.size > 60) {
      for (const [k, ts] of this.warmingBBoxFeeds) {
        if (now - ts >= 5 * 60_000) this.warmingBBoxFeeds.delete(k);
      }
    }

    if (missing.length > 0) {
      void this.prewarmFeeds(missing.slice(0, 2), 1);
    }
  }

  registerFeeds(feeds: TransitFeedConfig[]): void {
    for (const f of feeds) {
      this.feedsById.set(f.id, f);
    }
  }

  registerLiveRouteProvider(sourceId: string, provider: LiveRouteProvider): void {
    this.liveProviders.set(sourceId, provider);
  }

  registerScheduledStopProvider(sourceId: string, provider: ScheduledStopProvider): void {
    this.scheduledStopProviders.set(sourceId, provider);
  }

  registerScheduledTripProvider(
    sourceId: string,
    provider: ScheduledTripStopTimesProvider,
  ): void {
    this.scheduledTripProviders.set(sourceId, provider);
  }

  registerStopTypeOverrides(feedId: string, overrides: Map<string, VehicleType>): void {
    this.stopTypeOverrides.set(feedId, overrides);
    const metroIds = new Set<string>();
    for (const [stopId, vType] of overrides) {
      if (vType === 'metro') metroIds.add(stopId);
    }
    const idx = this.staticCache.get(feedId);
    if (idx && metroIds.size > 0) {
      const merged = idx.metroStopIds ?? new Set<string>();
      for (const sid of metroIds) merged.add(sid);
      idx.metroStopIds = merged;
    }
    if (this.sqliteStore.enabled && metroIds.size > 0) {
      this.sqliteStore.updateMetroStops(feedId, metroIds);
      this.lazyIndexCache.delete(feedId);
    }
  }

  private static canonicalStationBaseId(stopId: string): string {
    return stopId.replace(/:(station|platform:.*|p:.*)$/i, '');
  }

  private isRedundantOverlayFeed(feedId: string): boolean {
    const cfg = this.feedsById.get(feedId);
    const baseId = cfg?.schedule?.overlayFeedId ?? OVERLAY_FEED_ALIASES.get(feedId);
    return Boolean(baseId && baseId !== feedId && this.feedsById.has(baseId));
  }

  private resolveStopVehicleType(
    feedId: string,
    stopId: string,
    _stopName: string,
    cfg: TransitFeedConfig,
    idx?: CompactGtfsIndex | null,
  ): VehicleType {
    const baseId = RouteService.canonicalStationBaseId(stopId);
    const overrides = this.stopTypeOverrides.get(feedId);
    const override = overrides?.get(stopId) ?? overrides?.get(baseId);
    if (override) return override;
    if (idx?.metroStopIds?.has(stopId) || idx?.metroStopIds?.has(baseId)) return 'metro';
    if (cfg.schedule?.mode === 'metro-only') return 'bus';
    return cfg.defaultType;
  }

  /** Allows tests to pre-seed a static GTFS index without network calls */
  seedStaticIndex(feedId: string, index: CompactGtfsIndex): void {
    const overrides = this.stopTypeOverrides.get(feedId);
    if (overrides) {
      const metroIds = index.metroStopIds ?? new Set<string>();
      for (const [stopId, vType] of overrides) {
        if (vType === 'metro') metroIds.add(stopId);
      }
      if (metroIds.size > 0) index.metroStopIds = metroIds;
    }
    setBoundedLru(this.staticCache, feedId, index, this.maxStaticFeeds);
  }

  getSqliteStore(): GtfsSqliteStore {
    return this.sqliteStore;
  }

  getCacheSizes(): { staticFeeds: number; tripUpdates: number; resolved: number } {
    return {
      staticFeeds: this.staticCache.size,
      tripUpdates: this.tripUpdatesCache.size,
      resolved: this.resolvedCache.size,
    };
  }

  async getVehicleRoute(vehicleId: string): Promise<VehicleRouteDetails | null> {
    if (vehicleId.startsWith('trip:')) {
      const rest = vehicleId.slice(5);
      const colonIdx = rest.indexOf(':');
      if (colonIdx > 0) {
        const fId = rest.slice(0, colonIdx);
        const tId = rest.slice(colonIdx + 1);
        const res = await this.getTripStatus(fId, tId);
        return res?.route ?? null;
      }
    }

    const vehicle = this.store.get(vehicleId);
    if (!vehicle) return null;

    const now = Date.now();
    const cached = this.resolvedCache.get(vehicleId);
    if (cached && cached.expiresAt > now) {
      return {
        ...cached.data,
        trail: this.store.getTrail(vehicleId),
      };
    }

    const trail = this.store.getTrail(vehicleId);

    if (vehicle.type === 'aircraft') {
      const enriched = await this.flightEnrichment.buildEnrichedFlightRoute(vehicle, trail);
      setBoundedLru(
        this.resolvedCache,
        vehicleId,
        { data: enriched, expiresAt: now + RESOLVED_TTL_MS },
        150,
      );
      return enriched;
    }

    const feedId = vehicle.meta?.source || vehicleId.split(':')[0];
    const customProvider = this.liveProviders.get(feedId);
    if (customProvider) {
      const provided = await customProvider(vehicle, trail);
      if (provided) {
        this.backfillStopTimes(provided.allStops ?? []);
        this.backfillStopTimes(provided.previousStops ?? []);
        this.backfillStopTimes(provided.upcomingStops ?? []);
        if (provided.nextStop) this.backfillStopTimes([provided.nextStop]);
        if (!provided.serviceAlerts || provided.serviceAlerts.length === 0) {
          const feedCfgForAlerts = this.feedsById.get(feedId);
          const serviceAlerts = await raceWithTimeout(
            this.infomobility.getAlertsForService(
              {
                feedId,
                line: provided.routeShortName || vehicle.meta?.routeId || vehicle.callsign,
                operator: vehicle.meta?.operator || feedCfgForAlerts?.operator,
                city: vehicle.meta?.city || feedCfgForAlerts?.city,
                vehicleType: vehicle.type,
              },
              5,
            ),
            800,
            [],
          );
          if (serviceAlerts.length > 0) {
            provided.serviceAlerts = serviceAlerts;
          }
        }
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: provided, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
        return provided;
      }
    }

    const feedCfg = this.feedsById.get(feedId);

    if (!feedCfg?.staticGtfsUrl) {
      if (vehicle.type === 'ship') {
        const enriched = await this.shipEnrichment.buildEnrichedShipRoute(vehicle, trail);
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: enriched, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
        return enriched;
      }
      return this.buildTrailRoute(vehicle, trail);
    }

    if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedId, feedCfg.staticGtfsUrl)) {
      const tripUpdates = await raceWithTimeout(
        this.loadTripUpdates(feedCfg),
        2_500,
        this.tripUpdatesCache.get(feedCfg.id) ?? null,
      );
      let resolved = await this.resolveGtfsRouteFromSqlite(
        vehicle,
        trail,
        tripUpdates,
        feedId,
        feedCfg,
      );
      if (vehicle.type === 'ship') {
        resolved = await this.shipEnrichment.enrichExistingRoute(vehicle, resolved);
      }
      if (resolved.allStops.length > 0 || vehicle.type === 'ship') {
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: resolved, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
      }
      return resolved;
    }

    const [staticIdx, tripUpdates] = await Promise.all([
      this.loadStaticIndex(feedCfg),
      raceWithTimeout(
        this.loadTripUpdates(feedCfg),
        1_200,
        this.tripUpdatesCache.get(feedCfg.id) ?? null,
      ),
    ]);

    if (!staticIdx) {
      if (vehicle.type === 'ship') {
        const enriched = await this.shipEnrichment.buildEnrichedShipRoute(vehicle, trail);
        setBoundedLru(
          this.resolvedCache,
          vehicleId,
          { data: enriched, expiresAt: now + RESOLVED_TTL_MS },
          150,
        );
        return enriched;
      }
      return this.buildTrailRoute(vehicle, trail);
    }

    let resolved = await this.resolveGtfsRoute(
      vehicle,
      trail,
      staticIdx,
      tripUpdates,
      feedId,
      feedCfg,
    );
    if (vehicle.type === 'ship') {
      resolved = await this.shipEnrichment.enrichExistingRoute(vehicle, resolved);
    }
    if (resolved.allStops.length > 0 || vehicle.type === 'ship') {
      setBoundedLru(
        this.resolvedCache,
        vehicleId,
        { data: resolved, expiresAt: now + RESOLVED_TTL_MS },
        150,
      );
    }
    return resolved;
  }

  /**
   * Resolves status + full stop-by-stop timeline for a scheduled, passed, or completed trip
   * even when the live GPS vehicle is absent or has already finished its journey.
   */
  async getTripStatus(
    feedId: string,
    tripId: string,
    hints?: {
      stopId?: string;
      line?: string;
      destination?: string;
      scheduledTimeMs?: number;
      realTimeMs?: number;
      delaySec?: number;
      isCancelled?: boolean;
      isPassed?: boolean;
      platformLabel?: string;
    },
  ): Promise<{ vehicle: VehicleRecord; route: VehicleRouteDetails } | null> {
    if (!feedId || !tripId) return null;

    // 1) Prefer live vehicle if active in store for this trip (O(1) via tripIndex)
    const liveMatch = this.store.findByTripId(tripId, feedId);
    if (liveMatch) {
      const route = await this.getVehicleRoute(liveMatch.id);
      if (route) return { vehicle: liveMatch, route };
    }

    const syntheticId = `trip:${feedId}:${tripId}`;
    const now = Date.now();
    const cachedRoute = this.resolvedCache.get(syntheticId);
    const cachedVeh = this.tripVehicleSnapshotCache.get(syntheticId);
    if (cachedRoute && cachedRoute.expiresAt > now && cachedVeh && cachedVeh.expiresAt > now) {
      return { vehicle: cachedVeh.vehicle, route: cachedRoute.data };
    }

    const cfg = this.feedsById.get(feedId);
    if (!cfg) return null;

    const [idx, tuFeed] = await Promise.all([
      this.loadStaticIndex(cfg),
      this.loadTripUpdates(cfg),
    ]);

    const tripMeta = idx?.trips.get(tripId);
    const routeMeta = tripMeta ? idx?.routes.get(tripMeta.routeId) : undefined;
    const rawShort = hints?.line || routeMeta?.shortName || tripMeta?.routeId || '';
    const classified = cfg.classify
      ? cfg.classify(rawShort, routeMeta?.longName || '', routeMeta?.routeType)
      : undefined;
    const lineLabel = classified?.cleanRoute || rawShort || '?';
    const isMetroRoute =
      routeMeta?.routeType === 1 || routeMeta?.routeType === 401 || routeMeta?.routeType === 402;
    const resolvedType: VehicleType =
      (isMetroRoute ? 'metro' : classified?.type) ?? cfg.defaultType;

    const staticStops =
      idx &&
      (this.scheduledTripProviders.has(feedId) ||
        (cfg.staticGtfsUrl && !cfg.staticGtfsUrl.startsWith('http://localhost')))
        ? (await this.loadBatchTripStopTimes(cfg, new Set([tripId]))).get(tripId) ?? []
        : [];
    const tuEntry = tuFeed?.byTripId.get(tripId);
    const rtByStopId = new Map<string, NonNullable<typeof tuEntry>['stopUpdates'][number]>();
    const rtBySeq = new Map<number, NonNullable<typeof tuEntry>['stopUpdates'][number]>();
    if (tuEntry) {
      for (const stu of tuEntry.stopUpdates) {
        if (!rtByStopId.has(stu.stopId)) rtByStopId.set(stu.stopId, stu);
        if (stu.sequence !== undefined) rtBySeq.set(stu.sequence, stu);
      }
    }

    const dayInfo = getZonedDayInfo(idx?.agencyTimezone, now);
    const allStops: RouteStopInfo[] = [];

    if (staticStops.length > 0 && idx) {
      for (const st of staticStops) {
        const stopMeta = idx.stops.get(st.stopId);
        if (!stopMeta) continue;
        const rt = rtBySeq.get(st.sequence) ?? rtByStopId.get(st.stopId);
        const effDelay = rt?.delaySec ?? tuEntry?.delaySec ?? hints?.delaySec;
        const schedMs =
          st.arrivalSec !== undefined
            ? (() => {
                const baseMid =
                  st.arrivalSec >= 86_400 &&
                  Math.abs(dayInfo.yesterdayMidnightEpochMs + st.arrivalSec * 1000 - now) <
                    Math.abs(dayInfo.midnightEpochMs + st.arrivalSec * 1000 - now)
                    ? dayInfo.yesterdayMidnightEpochMs
                    : dayInfo.midnightEpochMs;
                return baseMid + st.arrivalSec * 1000;
              })()
            : rt?.arrivalTimeMs !== undefined && typeof effDelay === 'number'
              ? rt.arrivalTimeMs - effDelay * 1000
              : undefined;
        const realTimeMs =
          rt?.arrivalTimeMs ??
          (typeof effDelay === 'number' && schedMs !== undefined
            ? schedMs + effDelay * 1000
            : schedMs);
        allStops.push({
          id: st.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: st.sequence,
          arrivalTimeMs: realTimeMs ?? schedMs,
          scheduledTimeMs: schedMs,
          realTimeMs,
          delaySec: effDelay,
        });
      }
    } else if (tuEntry && tuEntry.stopUpdates.length > 0 && idx) {
      for (const stu of tuEntry.stopUpdates) {
        const stopMeta = idx.stops.get(stu.stopId);
        if (!stopMeta) continue;
        const effDelay = stu.delaySec ?? tuEntry.delaySec ?? hints?.delaySec;
        const realTimeMs = stu.arrivalTimeMs;
        const schedMs =
          realTimeMs !== undefined && typeof effDelay === 'number'
            ? realTimeMs - effDelay * 1000
            : undefined;
        allStops.push({
          id: stu.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: stu.sequence,
          arrivalTimeMs: realTimeMs,
          scheduledTimeMs: schedMs,
          realTimeMs,
          delaySec: effDelay,
        });
      }
    } else if (hints?.stopId && idx?.stops.get(hints.stopId)) {
      const sm = idx.stops.get(hints.stopId)!;
      allStops.push({
        id: hints.stopId,
        code: sm.code,
        name: sm.name,
        lat: sm.lat,
        lon: sm.lon,
        arrivalTimeMs: hints.realTimeMs ?? hints.scheduledTimeMs,
        scheduledTimeMs: hints.scheduledTimeMs,
        realTimeMs: hints.realTimeMs ?? hints.scheduledTimeMs,
        delaySec: hints.delaySec,
      });
    }

    // Optional Viaggiatreno live/post-arrival status enrichment for Italian trains
    const trainNum =
      resolvedType === 'train'
        ? extractRailTrainNumberStructured({ line: lineLabel, tripId })
        : undefined;
    let vtStatus: ViaggiatrenoDetailedStatus | null = null;
    if (
      this.allowViaggiatreno &&
      resolvedType === 'train' &&
      trainNum &&
      (feedId === 'italia-trenitalia' ||
        feedId === 'italia-italo' ||
        feedId.startsWith('italia') ||
        feedId === 'fr-sncf' ||
        feedId === 'fr-trenitalia')
    ) {
      vtStatus = await this.viaggiatreno
        .getTrainStatusByNumber(trainNum, allStops[0]?.name)
        .catch(() => null);
    }

    if (vtStatus && vtStatus.stops.length > 0) {
      if (allStops.length === 0) {
        const refLat = cfg.coverageBbox
          ? (cfg.coverageBbox.minLat + cfg.coverageBbox.maxLat) / 2
          : 45.06;
        const refLon = cfg.coverageBbox
          ? (cfg.coverageBbox.minLon + cfg.coverageBbox.maxLon) / 2
          : 7.68;
        vtStatus.stops.forEach((vs, i) => {
          const plat = vs.confirmedPlatform || vs.scheduledPlatform || vs.platform;
          const isUpcomingLiveStop =
            vs.realArrivalMs === undefined &&
            vs.realDepartureMs === undefined &&
            vs.realTimeMs === undefined;
          const delaySecEff =
            isUpcomingLiveStop && (!vs.delaySec || vs.delaySec === 0) && vtStatus?.delaySec && vtStatus.delaySec !== 0
              ? vtStatus.delaySec
              : vs.delaySec ?? vtStatus?.delaySec;
          allStops.push({
            id: `vt:${trainNum}:${i}`,
            name: vs.name,
            lat: refLat,
            lon: refLon,
            sequence: i + 1,
            scheduledTimeMs: vs.scheduledTimeMs,
            realTimeMs: vs.realTimeMs ?? vs.scheduledTimeMs,
            arrivalTimeMs: vs.realArrivalMs ?? vs.realTimeMs ?? vs.scheduledArrivalMs ?? vs.scheduledTimeMs,
            scheduledArrivalMs: vs.scheduledArrivalMs,
            realArrivalMs:
              vs.realArrivalMs ??
              (vs.scheduledArrivalMs !== undefined
                ? vs.scheduledArrivalMs + (delaySecEff ?? 0) * 1000
                : undefined),
            scheduledDepartureMs: vs.scheduledDepartureMs,
            realDepartureMs:
              vs.realDepartureMs ??
              (vs.scheduledDepartureMs !== undefined
                ? vs.scheduledDepartureMs + (delaySecEff ?? 0) * 1000
                : undefined),
            delaySec: delaySecEff,
            platformLabel: plat,
            scheduledPlatform: vs.scheduledPlatform,
            confirmedPlatform: vs.confirmedPlatform,
            isPlatformConfirmed: vs.isPlatformConfirmed ?? Boolean(vs.confirmedPlatform),
          });
        });
      } else {
        const applied = this.applyViaggiatrenoEnrichment(allStops, [], -1, vtStatus);
        if (!applied.matched) {
          vtStatus = null;
        }
      }
    } else if (vtStatus && allStops.length >= 2) {
      const vtDestNorm = vtStatus.destination ? normalizeStopName(vtStatus.destination) : '';
      const vtOrigNorm = vtStatus.origin ? normalizeStopName(vtStatus.origin) : '';
      const endpointMatches = allStops.some((s) => {
        const ns = normalizeStopName(s.name);
        if (!ns) return false;
        return (
          (vtDestNorm.length >= 3 && (ns === vtDestNorm || ns.includes(vtDestNorm) || vtDestNorm.includes(ns))) ||
          (vtOrigNorm.length >= 3 && (ns === vtOrigNorm || ns.includes(vtOrigNorm) || vtOrigNorm.includes(ns)))
        );
      });
      if (!endpointMatches) {
        vtStatus = null;
      }
    }

    let nextIdx = -1;
    if (allStops.length > 0) {
      nextIdx = allStops.findIndex((s) => {
        const t = s.realTimeMs ?? s.scheduledTimeMs ?? s.arrivalTimeMs;
        return t !== undefined && t >= now - 45_000;
      });
    }

    const isCancelled = Boolean(tuEntry?.isCancelled || hints?.isCancelled || vtStatus?.cancelled);
    const isCompleted =
      Boolean(vtStatus?.arrived) ||
      (allStops.length > 0 &&
        nextIdx === -1 &&
        ((allStops[allStops.length - 1]?.realTimeMs ??
          allStops[allStops.length - 1]?.scheduledTimeMs ??
          0) <
          now - 45_000 ||
          Boolean(hints?.isPassed)));

    if (allStops.length > 0) {
      allStops.forEach((s, i) => {
        s.isPassed = nextIdx === -1 ? true : i < nextIdx;
        s.isNext = i === nextIdx;
      });
    }

    let shape: Array<[number, number]> = [];
    if (tripMeta?.shapeId && idx) {
      const flat = idx.shapes.get(tripMeta.shapeId);
      if (flat) {
        for (let i = 0; i < flat.length; i += 2) shape.push([flat[i], flat[i + 1]]);
      }
    }
    shape = await this.resolveDetailedNetworkShape({
      baseShape: shape,
      vehicleType: resolvedType,
      feedId,
      routeKey: `${tripMeta?.routeId || tripId}`,
      allStops,
      nextIdx,
    });

    const nextStop = nextIdx >= 0 ? allStops[nextIdx] : undefined;
    const delaySec =
      vtStatus?.delaySec ??
      nextStop?.delaySec ??
      tuEntry?.delaySec ??
      hints?.delaySec ??
      allStops[allStops.length - 1]?.delaySec;
    this.backfillStopTimes(allStops, delaySec);

    const previousStops =
      nextIdx === -1 ? allStops : nextIdx > 0 ? allStops.slice(0, nextIdx) : [];
    const upcomingStops = nextIdx >= 0 ? allStops.slice(nextIdx) : [];
    const lastStop = allStops.length > 0 ? allStops[allStops.length - 1] : undefined;
    const anchorStop =
      (nextIdx > 0 ? allStops[nextIdx - 1] : undefined) ??
      lastStop ??
      allStops[0];

    const destination =
      tripMeta?.headsign?.trim() ||
      vtStatus?.destination ||
      hints?.destination ||
      lastStop?.name ||
      routeMeta?.longName ||
      lineLabel;

    const callsign =
      trainNum && !lineLabel.includes(trainNum)
        ? `${lineLabel} ${trainNum}`
        : lineLabel;

    const fallbackLat =
      anchorStop?.lat ??
      (cfg.coverageBbox ? (cfg.coverageBbox.minLat + cfg.coverageBbox.maxLat) / 2 : 45.06);
    const fallbackLon =
      anchorStop?.lon ??
      (cfg.coverageBbox ? (cfg.coverageBbox.minLon + cfg.coverageBbox.maxLon) / 2 : 7.68);

    const tripStatus: VehicleMeta['tripStatus'] = isCompleted
      ? 'completed'
      : hints?.isPassed && previousStops.length > 0
        ? 'passed_stop'
        : 'scheduled';

    const vehicle: VehicleRecord = {
      id: syntheticId,
      type: resolvedType,
      callsign,
      lat: fallbackLat,
      lon: fallbackLon,
      altitude: 0,
      speed: 0,
      heading: 0,
      updatedAt: now,
      meta: {
        source: feedId,
        operator: cfg.operator,
        city: cfg.city,
        routeId: lineLabel,
        rawRouteId: tripMeta?.routeId,
        tripId,
        origin: allStops[0]?.name || vtStatus?.origin,
        destination,
        isScheduled: true,
        tripStatus,
        lastDetectedStopName:
          vtStatus?.lastDetectedStopName ||
          (isCompleted ? lastStop?.name : previousStops[previousStops.length - 1]?.name),
        lastDetectedTimeMs: vtStatus?.lastDetectedTimeMs,
        officialNotice: vtStatus?.officialNotice,
        anomalyType: vtStatus?.anomalyType,
        viaggiatrenoUrl: vtStatus?.viaggiatrenoUrl,
        smartCaringNotices: vtStatus?.smartCaringNotices,
      },
    };

    const serviceAlerts = await raceWithTimeout(
      this.infomobility.getAlertsForService(
        {
          feedId,
          line: lineLabel,
          operator: cfg.operator,
          city: cfg.city,
          vehicleType: resolvedType,
        },
        5,
      ),
      800,
      [],
    );

    const route: VehicleRouteDetails = {
      vehicleId: syntheticId,
      routeShortName: lineLabel,
      routeLongName: routeMeta?.longName || undefined,
      destination,
      nextStop,
      previousStops,
      upcomingStops,
      allStops,
      shape,
      trail: [],
      delaySec,
      isCancelled: isCancelled || undefined,
      lastDetectedStopName:
        vtStatus?.lastDetectedStopName ||
        (isCompleted ? lastStop?.name : previousStops[previousStops.length - 1]?.name),
      lastDetectedTimeMs: vtStatus?.lastDetectedTimeMs,
      officialNotice: vtStatus?.officialNotice,
      anomalyType: vtStatus?.anomalyType,
      viaggiatrenoUrl: vtStatus?.viaggiatrenoUrl,
      smartCaringNotices: vtStatus?.smartCaringNotices,
      serviceAlerts: serviceAlerts.length > 0 ? serviceAlerts : undefined,
      source: 'gtfs',
    };

    setBoundedLru(
      this.resolvedCache,
      syntheticId,
      { data: route, expiresAt: now + RESOLVED_TTL_MS },
      150,
    );
    setBoundedLru(
      this.tripVehicleSnapshotCache,
      syntheticId,
      { vehicle, expiresAt: now + RESOLVED_TTL_MS },
      150,
    );

    return { vehicle, route };
  }

  private discoverFeedsForBBox(bbox: BoundingBox): string[] {
    const feedIds = new Set<string>();

    // Check pre-seeded static caches first (only if their coverage overlaps this bbox)
    for (const feedId of this.staticCache.keys()) {
      if (this.isRedundantOverlayFeed(feedId)) continue;
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;
      if (!cfg.coverageBbox || bboxesOverlap(bbox, cfg.coverageBbox)) {
        feedIds.add(feedId);
      }
    }

    // Check configured city coverages (loaded from JSON + dynamic feed registrations)
    const seenCovIds = new Set<string>();
    for (const cov of FEED_COVERAGE_BOXES) {
      seenCovIds.add(cov.feedId);
      if (this.isRedundantOverlayFeed(cov.feedId)) continue;
      if (bboxesOverlap(bbox, cov.bbox) && this.feedsById.has(cov.feedId)) {
        feedIds.add(cov.feedId);
      }
    }
    for (const [feedId, cfg] of this.feedsById) {
      if (seenCovIds.has(feedId) || !cfg.coverageBbox || this.isRedundantOverlayFeed(feedId)) continue;
      if (bboxesOverlap(bbox, cfg.coverageBbox)) {
        feedIds.add(feedId);
      }
    }

    // Check live vehicles near bbox
    const padBBox: BoundingBox = {
      minLat: bbox.minLat - 0.08,
      maxLat: bbox.maxLat + 0.08,
      minLon: bbox.minLon - 0.1,
      maxLon: bbox.maxLon + 0.1,
    };
    const nearby = this.store.queryBBox(padBBox, ['bus', 'tram', 'metro', 'train', 'ship'], 400);
    for (const v of nearby) {
      const rawSrc = v.meta?.source || v.id.split(':')[0];
      const src = OVERLAY_FEED_ALIASES.get(rawSrc) ?? rawSrc;
      if (!this.isRedundantOverlayFeed(src) && this.feedsById.has(src)) feedIds.add(src);
    }

    return Array.from(feedIds);
  }

  private backfillStopTimes(stops: RouteStopInfo[], fallbackDelaySec?: number): void {
    for (const s of stops) {
      const delay = s.delaySec ?? fallbackDelaySec;
      const offsetMs = typeof delay === 'number' && Number.isFinite(delay) ? delay * 1000 : 0;
      const baseMs = s.realTimeMs ?? s.scheduledTimeMs ?? s.arrivalTimeMs;
      if (baseMs === undefined) continue;
      if (s.scheduledTimeMs === undefined) {
        s.scheduledTimeMs = s.realTimeMs !== undefined ? s.realTimeMs - offsetMs : baseMs;
      }
      if (s.realTimeMs === undefined) {
        s.realTimeMs = s.scheduledTimeMs + offsetMs;
      }
      if (s.arrivalTimeMs === undefined) {
        s.arrivalTimeMs = s.realTimeMs ?? s.scheduledTimeMs;
      }
    }
  }

  /**
   * Returns interactive transit stop pins inside a camera bounding box.
   * For regional zooms (or when onlyTrainStations=true), exposes rail stations cleanly.
   */
  /**
   * Proactively warms SQLite DB handles, trip_updates GTFS-RT caches, and stop_times indexes
   * in the background as soon as the user zooms into a city viewport.
   */
  prewarmViewport(lat: number, lon: number): void {
    const feedIds = this.discoverFeedsForBBox({
      minLat: lat - 0.06,
      maxLat: lat + 0.06,
      minLon: lon - 0.06,
      maxLon: lon + 0.06,
    });
    if (feedIds.length === 0) return;

    const now = Date.now();
    const sorted = [...feedIds].sort((a, b) => {
      const ta = this.feedsById.get(a)?.defaultType === 'train' ? 1 : 0;
      const tb = this.feedsById.get(b)?.defaultType === 'train' ? 1 : 0;
      return ta - tb;
    });

    for (const fid of sorted.slice(0, 4)) {
      const lastAt = this.viewportPrewarmAt.get(fid) ?? 0;
      if (now - lastAt < 15_000) continue;
      const cfg = this.feedsById.get(fid);
      if (!cfg) continue;
      this.viewportPrewarmAt.set(fid, now);

      if (cfg.providerType === 'gtfs-rt' && cfg.url) {
        void this.loadTripUpdates(cfg).catch(() => undefined);
      }

      if (cfg.staticGtfsUrl) {
        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(fid, cfg.staticGtfsUrl)) {
          // Open DB handle & pre-index stop_times if missing so 1st stop/vehicle click is instant
          this.sqliteStore.getDiagnostics(fid);
          void this.sqliteStore
            .ensureStopTimesIndexed(fid, cfg.staticGtfsUrl, cfg.headers ?? {})
            .catch(() => undefined);
        } else if (!this.staticCache.has(fid)) {
          void this.loadStaticIndex(cfg).catch(() => undefined);
        }
      }
    }
  }

  async getStopsInBounds(
    bbox: BoundingBox,
    maxStops = 240,
    options?: { onlyTrainStations?: boolean },
  ): Promise<MapStopPin[]> {
    const res = await this.getStopsInBoundsDetailed(bbox, maxStops, options);
    return res.stops;
  }

  async getStopsInBoundsDetailed(
    bbox: BoundingBox,
    maxStops = 1200,
    options?: { onlyTrainStations?: boolean },
  ): Promise<{ stops: MapStopPin[]; partial: boolean; truncated: boolean }> {
    const latSpan = Math.abs(bbox.maxLat - bbox.minLat);
    const lonSpan = Math.abs(bbox.maxLon - bbox.minLon);
    const regionalRailMode = Boolean(options?.onlyTrainStations) || latSpan > 0.35 || lonSpan > 0.45;

    // Avoid returning tens of thousands of pins when zoomed far out at continental scale
    if (latSpan > 1.35 || lonSpan > 1.85) {
      return { stops: [], partial: false, truncated: false };
    }

    // Fast quantized bbox cache (3 decimals ≈ 110m) so repeated pans/zooms return in <1ms
    const cacheKey = !process.env.VITEST
      ? `${bbox.minLat.toFixed(3)},${bbox.maxLat.toFixed(3)},${bbox.minLon.toFixed(3)},${bbox.maxLon.toFixed(3)}|${maxStops}|${regionalRailMode ? 1 : 0}`
      : null;
    if (cacheKey) {
      const cached = this.stopsBBoxCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return { stops: cached.data, partial: false, truncated: cached.truncated };
      }
    }

    let feedIds = this.discoverFeedsForBBox(bbox);
    if (regionalRailMode) {
      feedIds = feedIds.filter((fid) => this.feedsById.get(fid)?.defaultType === 'train');
    }
    if (feedIds.length === 0) {
      return { stops: [], partial: false, truncated: false };
    }

    if (!regionalRailMode) {
      this.prewarmViewport((bbox.minLat + bbox.maxLat) / 2, (bbox.minLon + bbox.maxLon) / 2);
    }

    const rawStops: MapStopPin[] = [];
    let hasPendingFeed = false;

    await Promise.all(
      feedIds.map(async (feedId) => {
        if (this.isRedundantOverlayFeed(feedId)) return;
        const cfg = this.feedsById.get(feedId);
        if (!cfg) return;

        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl)) {
          const rows = this.sqliteStore.queryStopsInBBox(
            feedId,
            bbox.minLat,
            bbox.maxLat,
            bbox.minLon,
            bbox.maxLon,
          );
          if (rows) {
            for (const { stopId, meta, isMetro, routeTypes } of rows) {
              if (/:(platform:|p:)/i.test(stopId)) continue;
              const baseId = RouteService.canonicalStationBaseId(stopId);
              if (
                (meta.locationType === 1 || /:station$/i.test(stopId)) &&
                baseId !== stopId &&
                this.sqliteStore.getStop(feedId, baseId)
              ) {
                continue;
              }
              const overrides = this.stopTypeOverrides.get(feedId);
              const override = overrides?.get(stopId) ?? overrides?.get(baseId);
              const modePriority: Record<VehicleType, number> = {
                train: 0,
                metro: 1,
                tram: 2,
                bus: 3,
                ship: 4,
                aircraft: 5,
              };
              const modeSet = new Set<VehicleType>();
              if (override) modeSet.add(override);
              if (isMetro) modeSet.add('metro');
              if (routeTypes && routeTypes.length > 0) {
                for (const rt of routeTypes) {
                  const mapped = mapGtfsRouteTypeToVehicleType(rt);
                  if (mapped) modeSet.add(mapped);
                }
              }
              const vehicleTypes = Array.from(modeSet).sort(
                (a, b) => (modePriority[a] ?? 9) - (modePriority[b] ?? 9),
              );
              const vehicleType: VehicleType =
                override ??
                vehicleTypes[0] ??
                (isMetro ? 'metro' : cfg.defaultType);
              rawStops.push({
                stopId,
                stopCode: meta.code,
                stopName: meta.name,
                desc: meta.desc,
                feedId,
                city: cfg.city,
                operator: cfg.operator,
                vehicleType,
                ...(vehicleTypes.length > 1 ? { vehicleTypes } : {}),
                lat: meta.lat,
                lon: meta.lon,
              });
            }
            return;
          }
        }

        const idx = this.staticCache.has(feedId)
          ? await this.loadStaticIndex(cfg)
          : await raceWithTimeout(this.loadStaticIndex(cfg), 1_500, null);
        if (!idx) {
          hasPendingFeed = true;
          return;
        }

        for (const [stopId, meta] of queryStopsInBBoxFromIndex(
          idx,
          bbox.minLat,
          bbox.maxLat,
          bbox.minLon,
          bbox.maxLon,
        )) {
          // Skip explicit platform sub-stops (:platform:1, :p:2) so tracks don't clutter station pins
          if (/:(platform:|p:)/i.test(stopId)) continue;
          // Skip parent :station wrapper if the canonical base stopId (used by trip-updates) is also present
          const baseId = RouteService.canonicalStationBaseId(stopId);
          if ((meta.locationType === 1 || /:station$/i.test(stopId)) && baseId !== stopId && idx.stops.has(baseId)) {
            continue;
          }
          const vehicleType = this.resolveStopVehicleType(feedId, stopId, meta.name, cfg, idx);
          rawStops.push({
            stopId,
            stopCode: meta.code,
            stopName: meta.name,
            desc: meta.desc,
            feedId,
            city: cfg.city,
            operator: cfg.operator,
            vehicleType,
            lat: meta.lat,
            lon: meta.lon,
          });
        }
      }),
    );

    if (rawStops.length === 0) {
      return { stops: [], partial: hasPendingFeed, truncated: false };
    }

    // Deduplicate overlapping station pins (e.g. Trenitalia + Italo + Eurostar/SNCF/DB at the same station)
    const pinPriority = (s: MapStopPin): number => {
      let p = 0;
      if (
        s.feedId === 'italia-trenitalia' ||
        s.feedId === 'eu-eurostar' ||
        s.feedId === 'fr-sncf' ||
        s.feedId === 'de-db-fv' ||
        /-metro$/i.test(s.feedId)
      ) {
        p += 4;
      }
      if (!/:(station|platform:|p:)/i.test(s.stopId)) p += 2;
      if (s.stopCode) p += 1;
      return p;
    };
    const dedupedStops: MapStopPin[] = [];
    for (const cand of rawStops) {
      if (cand.vehicleType === 'train' || cand.vehicleType === 'metro') {
        const candNorm = normalizeStopName(cand.stopName);
        const candMetroNorm = cand.vehicleType === 'metro' ? normalizeMetroBaseName(cand.stopName) : candNorm;
        const candBase = RouteService.canonicalStationBaseId(cand.stopId);
        let merged = false;
        for (let i = 0; i < dedupedStops.length; i++) {
          const prev = dedupedStops[i];
          if (prev.vehicleType !== cand.vehicleType) continue;
          const dist = haversineDistanceMeters(cand.lat, cand.lon, prev.lat, prev.lon);
          const sameName = candNorm.length > 0 && candNorm === normalizeStopName(prev.stopName);
          const sameMetroName =
            cand.vehicleType === 'metro' &&
            candMetroNorm.length > 0 &&
            candMetroNorm === normalizeMetroBaseName(prev.stopName);
          const isDuplicateStation =
            cand.vehicleType === 'train'
              ? (prev.feedId === cand.feedId &&
                  RouteService.canonicalStationBaseId(prev.stopId) === candBase &&
                  dist <= 350) ||
                (sameName && dist <= 320) ||
                (prev.feedId !== cand.feedId && dist <= 240)
              : (prev.feedId === cand.feedId && RouteService.canonicalStationBaseId(prev.stopId) === candBase && dist <= 220) ||
                ((sameName || sameMetroName) && dist <= 135);
          if (isDuplicateStation) {
            if (pinPriority(cand) > pinPriority(prev)) {
              dedupedStops[i] = cand;
            }
            merged = true;
            break;
          }
        }
        if (merged) continue;
      }
      dedupedStops.push(cand);
    }

    // Sort rail/metro deterministically by proximity to viewport center, reserving priority slots
    // so dense bus stop grids never evict major train or metro stations at city zoom.
    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;
    const byCenterDist = (a: MapStopPin, b: MapStopPin) => {
      const da = (a.lat - centerLat) ** 2 + (a.lon - centerLon) ** 2;
      const db = (b.lat - centerLat) ** 2 + (b.lon - centerLon) ** 2;
      return da - db || a.stopId.localeCompare(b.stopId);
    };

    const railAndMetro: MapStopPin[] = [];
    const surfaceStops: MapStopPin[] = [];
    for (const s of dedupedStops) {
      if (s.vehicleType === 'train' || s.vehicleType === 'metro') {
        railAndMetro.push(s);
      } else {
        surfaceStops.push(s);
      }
    }
    railAndMetro.sort(byCenterDist);

    const priorityRail = railAndMetro.slice(
      0,
      Math.min(110, Math.max(35, Math.floor(maxStops * 0.35))),
    );
    const remainingSlots = Math.max(0, maxStops - priorityRail.length);

    let selectedSurface: MapStopPin[];
    if (surfaceStops.length <= remainingSlots) {
      surfaceStops.sort(byCenterDist);
      selectedSurface = surfaceStops;
    } else {
      const targetCells = Math.max(24, Math.min(120, Math.floor(remainingSlots / 2)));
      const area = Math.max(1e-7, (bbox.maxLat - bbox.minLat) * (bbox.maxLon - bbox.minLon));
      const rawStep = Math.sqrt(area / targetCells);
      const gridSteps = [0.002, 0.004, 0.008, 0.016, 0.032, 0.064];
      const cellDeg = gridSteps.find((step) => step >= rawStep) ?? 0.064;

      const buckets = new Map<string, { gx: number; gy: number; items: MapStopPin[] }>();
      for (const s of surfaceStops) {
        const gx = Math.floor(s.lat / cellDeg);
        const gy = Math.floor(s.lon / cellDeg);
        const key = `${gx},${gy}`;
        let bucket = buckets.get(key);
        if (!bucket) {
          bucket = { gx, gy, items: [] };
          buckets.set(key, bucket);
        }
        bucket.items.push(s);
      }

      const sortedBuckets = Array.from(buckets.entries()).sort((a, b) => {
        const [keyA, ba] = a;
        const [keyB, bb] = b;
        const bLatA = (ba.gx + 0.5) * cellDeg;
        const bLonA = (ba.gy + 0.5) * cellDeg;
        const bLatB = (bb.gx + 0.5) * cellDeg;
        const bLonB = (bb.gy + 0.5) * cellDeg;
        const dA = (bLatA - centerLat) ** 2 + (bLonA - centerLon) ** 2;
        const dB = (bLatB - centerLat) ** 2 + (bLonB - centerLon) ** 2;
        return dA - dB || keyA.localeCompare(keyB);
      });

      for (const [, bucket] of sortedBuckets) {
        bucket.items.sort((a, b) => {
          const ta = a.vehicleType === 'tram' ? 0 : 1;
          const tb = b.vehicleType === 'tram' ? 0 : 1;
          if (ta !== tb) return ta - tb;
          const ca = a.stopCode ? 0 : 1;
          const cb = b.stopCode ? 0 : 1;
          if (ca !== cb) return ca - cb;
          return a.stopId.localeCompare(b.stopId);
        });
      }

      selectedSurface = [];
      let round = 0;
      while (selectedSurface.length < remainingSlots) {
        let pickedAny = false;
        for (const [, bucket] of sortedBuckets) {
          if (round < bucket.items.length) {
            selectedSurface.push(bucket.items[round]);
            pickedAny = true;
            if (selectedSurface.length >= remainingSlots) break;
          }
        }
        if (!pickedAny) break;
        round++;
      }
    }

    const selected = [...priorityRail, ...selectedSurface];

    // Annotate twin / opposite-side stops within 65 meters using O(N) spatial micro-grid
    const TWIN_CELL_DEG = 0.001; // ~111 m lat
    const twinGrid = new Map<string, number[]>();
    for (let i = 0; i < selected.length; i++) {
      const r = Math.floor(selected[i].lat / TWIN_CELL_DEG);
      const c = Math.floor(selected[i].lon / TWIN_CELL_DEG);
      const gKey = `${r}:${c}`;
      let bucket = twinGrid.get(gKey);
      if (!bucket) {
        bucket = [];
        twinGrid.set(gKey, bucket);
      }
      bucket.push(i);
    }
    for (let i = 0; i < selected.length; i++) {
      const si = selected[i];
      const r = Math.floor(si.lat / TWIN_CELL_DEG);
      const c = Math.floor(si.lon / TWIN_CELL_DEG);
      let twins = 0;
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const bucket = twinGrid.get(`${r + dr}:${c + dc}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k++) {
            const j = bucket[k];
            if (i === j) continue;
            const d = haversineDistanceMeters(si.lat, si.lon, selected[j].lat, selected[j].lon);
            if (d <= 65) twins++;
          }
        }
      }
      if (twins > 0) si.twinCount = twins + 1;
    }

    const truncated = selected.length < dedupedStops.length;
    if (cacheKey && !hasPendingFeed) {
      setBoundedLru(
        this.stopsBBoxCache,
        cacheKey,
        { data: selected, truncated, expiresAt: Date.now() + STOPS_BBOX_CACHE_TTL_MS },
        120,
      );
    }

    return { stops: selected, partial: hasPendingFeed, truncated };
  }

  /**
   * Finds the best matching GTFS stop within radiusMeters of a clicked map coordinate.
   * Supports optional base-map POI hints (`name` and `preferType`) so clicking a railway station
   * icon reliably binds to the rail station even if bus stops sit closer to the POI marker.
   */
  async findNearbyStop(
    lat: number,
    lon: number,
    radiusMeters = 55,
    options?: { name?: string; preferType?: VehicleType },
  ): Promise<MapStopPin | null> {
    const delta = Math.max(0.0025, (radiusMeters * 1.35) / 111_000);
    const stops = await this.getStopsInBounds(
      {
        minLat: lat - delta,
        maxLat: lat + delta,
        minLon: lon - delta,
        maxLon: lon + delta,
      },
      360,
    );

    const rawHint = options?.name ? normalizeStopName(options.name) : '';
    const hintTokens = rawHint
      .split(/\s+/)
      .filter((t) => t.length >= 2 && !['stazione', 'station', 'fermata', 'fs', 'di', 'metro'].includes(t));

    let best: MapStopPin | null = null;
    let bestScore = Infinity;

    for (const s of stops) {
      const d = haversineDistanceMeters(lat, lon, s.lat, s.lon);
      if (d > radiusMeters) continue;

      let score = d;
      if (options?.preferType) {
        if (s.vehicleType === options.preferType) {
          score -= 420;
        } else if (options.preferType === 'train') {
          score += s.vehicleType === 'metro' ? 360 : 260;
        } else if (options.preferType === 'metro' && s.vehicleType === 'train') {
          score += 360;
        }
      }

      if (hintTokens.length > 0) {
        const stopNorm = normalizeStopName(s.stopName);
        if (stopNorm === rawHint) {
          score -= 520;
        } else {
          let hits = 0;
          for (const tok of hintTokens) {
            if (stopNorm.includes(tok)) hits++;
          }
          if (hits > 0) {
            score -= Math.round(380 * (hits / hintTokens.length));
          }
        }
      }

      if (score < bestScore) {
        bestScore = score;
        best = s;
      }
    }

    return best;
  }

  /**
   * Searches stops using multi-token fuzzy matching across stop names, codes, cities, and operators.
   * Automatically loads matching city feeds if the user includes a city keyword (e.g. "torino xvii").
   */
  async searchStops(
    query: string,
    lat?: number,
    lon?: number,
    limit = 10,
  ): Promise<MapStopPin[]> {
    const rawNorm = normalizeStopName(query);
    const normQ = expandItalianStopQuery(rawNorm) || rawNorm;
    const rawLower = query.trim().toLowerCase();
    if (normQ.length < 1) return [];
    if (normQ.length === 1 && (!Number.isFinite(lat) || !Number.isFinite(lon))) return [];

    const tokens = normQ.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return [];

    const STATION_INDICATOR_TOKENS = new Set([
      'stazione',
      'staz',
      'fs',
      'ferroviaria',
      'ferrovia',
      'treno',
      'treni',
      'rfi',
    ]);
    const queryHasStationToken = tokens.some((t) => STATION_INDICATOR_TOKENS.has(t));
    const queryWithoutStation = tokens
      .filter((t) => !STATION_INDICATOR_TOKENS.has(t))
      .join(' ')
      .trim();

    // Lazy-load any city feeds explicitly mentioned in the query (even when viewport is elsewhere)
    const feedsToEnsure = new Set<string>();
    for (const [fid, cfg] of this.feedsById) {
      if (this.isRedundantOverlayFeed(fid)) continue;
      const cityNorm = normalizeStopName(cfg.city);
      const opNorm = normalizeStopName(cfg.operator);
      const feedNorm = normalizeStopName(fid);
      const ctxWords = `${cityNorm} ${opNorm} ${feedNorm}`.split(/\s+/).filter(Boolean);
      for (const tok of tokens) {
        if (tok.length >= 3 && ctxWords.some((w) => w.startsWith(tok))) {
          feedsToEnsure.add(fid);
        }
      }
      if (cfg.defaultType === 'train' && (tokens.some((t) => t.length >= 3) || queryHasStationToken)) {
        feedsToEnsure.add(fid);
      }
    }

    if (lat !== undefined && lon !== undefined) {
      for (const fid of this.discoverFeedsForBBox({
        minLat: lat - 0.15,
        maxLat: lat + 0.15,
        minLon: lon - 0.2,
        maxLon: lon + 0.2,
      }).slice(0, 5)) {
        feedsToEnsure.add(fid);
      }
    }

    if (feedsToEnsure.size > 0) {
      // Prioritize Italian feeds ahead of foreign cross-border rail feeds before capping at 6
      const sortedFeedsToEnsure = Array.from(feedsToEnsure).sort((a, b) => {
        const ca = this.feedsById.get(a);
        const cb = this.feedsById.get(b);
        const aIt = ca?.country === 'IT' ? 0 : 1;
        const bIt = cb?.country === 'IT' ? 0 : 1;
        return aIt - bIt;
      });
      await Promise.all(
        sortedFeedsToEnsure
          .slice(0, 6)
          .map((fid) => {
            const cfg = this.feedsById.get(fid);
            if (!cfg) return Promise.resolve(null);
            if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(fid, cfg.staticGtfsUrl)) {
              return Promise.resolve(null);
            }
            if (this.staticCache.has(fid)) return Promise.resolve(null);
            // Cap uncached ZIP wait at 450ms so search responds fast even on cold cities
            return raceWithTimeout(this.loadStaticIndex(cfg), 450, null);
          }),
      );
    }

    const matches: Array<{ pin: MapStopPin; score: number }> = [];
    const partialMatches: Array<{ pin: MapStopPin; score: number }> = [];
    const seenStopKeys = new Set<string>();

    const scoreStopCandidate = (
      feedId: string,
      stopId: string,
      meta: GtfsStopMeta,
      cfg: TransitFeedConfig,
      resolvedVehicleType: VehicleType,
      feedContext: string,
      hasExplicitCityMatch: boolean,
      resolvedVehicleTypes?: VehicleType[],
      bm25Rank?: number,
    ) => {
      const seenKey = `${feedId}:${stopId}`;
      if (seenStopKeys.has(seenKey)) return;
      seenStopKeys.add(seenKey);

      const nameNorm = normalizeStopName(meta.name);
      const codeLower = meta.code?.toLowerCase() || '';
      const idLower = stopId.toLowerCase();
      const descNorm = meta.desc ? normalizeStopName(meta.desc) : '';

      // Exact code/ID shortcut
      if (codeLower === rawLower || idLower === rawLower) {
        matches.push({
          pin: {
            stopId,
            stopCode: meta.code,
            stopName: meta.name,
            desc: meta.desc,
            feedId,
            city: cfg.city,
            operator: cfg.operator,
            vehicleType: resolvedVehicleType,
            ...(resolvedVehicleTypes && resolvedVehicleTypes.length > 1
              ? { vehicleTypes: resolvedVehicleTypes }
              : {}),
            lat: meta.lat,
            lon: meta.lon,
          },
          score: 140,
        });
        return;
      }

      const stopWords = nameNorm.split(/\s+/).filter(Boolean);
      const feedContextWords = new Set(feedContext.split(/\s+/).filter(Boolean));
      const stopTextHaystack = `${nameNorm} ${codeLower} ${descNorm}`;
      const metaIsStation =
        meta.locationType === 1 || /:(station)$/i.test(stopId) || resolvedVehicleType === 'train';

      let matchedTokens = 0;
      let score = 0;
      let matchedInStopText = 0;
      let longestMatchedInStopText = 0;

      for (const tok of tokens) {
        if (STATION_INDICATOR_TOKENS.has(tok) && metaIsStation) {
          score += 55;
          matchedTokens++;
          matchedInStopText++;
          continue;
        }

        const wordExact = stopWords.some((w) => w === tok);
        const wordPrefix = stopWords.some((w) => w.startsWith(tok));
        const inName = nameNorm.includes(tok);
        const inCodeOrDesc = codeLower.includes(tok) || descNorm.includes(tok);

        if (wordExact) {
          score += 42;
          matchedTokens++;
          matchedInStopText++;
          if (tok.length > longestMatchedInStopText) longestMatchedInStopText = tok.length;
        } else if (wordPrefix) {
          score += 30;
          matchedTokens++;
          matchedInStopText++;
          if (tok.length > longestMatchedInStopText) longestMatchedInStopText = tok.length;
        } else if (inName) {
          score += 18;
          matchedTokens++;
          matchedInStopText++;
          if (tok.length > longestMatchedInStopText) longestMatchedInStopText = tok.length;
        } else if (inCodeOrDesc) {
          score += 14;
          matchedTokens++;
          matchedInStopText++;
          if (tok.length > longestMatchedInStopText) longestMatchedInStopText = tok.length;
        } else if (tok.length >= 2 && feedContextWords.has(tok)) {
          score += 16;
          matchedTokens++;
        } else if (stopTextHaystack.includes(tok)) {
          score += 8;
          matchedTokens++;
        }
      }

      const allTokensMatch = matchedTokens === tokens.length;
      if (matchedInStopText === 0) return;
      if (!allTokensMatch && !(tokens.length >= 2 && longestMatchedInStopText >= 4)) return;

      // Add real IDF relevance from SQLite FTS5 BM25 (capped so tiny foreign DBs never overpower national DBs)
      if (typeof bm25Rank === 'number' && Number.isFinite(bm25Rank) && bm25Rank < 0) {
        score += Math.min(20, Math.max(0, -bm25Rank * 2.5));
      }
      if (allTokensMatch) {
        score += 55;
      } else {
        score += Math.round((matchedTokens / Math.max(1, tokens.length)) * 24);
      }

      if (nameNorm === normQ) score += 45;
      else if (queryWithoutStation && nameNorm === queryWithoutStation) score += 55;
      else if (nameNorm.startsWith(normQ) || (queryWithoutStation && nameNorm.startsWith(queryWithoutStation))) score += 25;
      else if (nameNorm.includes(normQ) || (queryWithoutStation && nameNorm.includes(queryWithoutStation))) score += 14;

      if (resolvedVehicleType === 'train') {
        score += nameNorm === normQ ? 34 : 22;
        if (queryHasStationToken) score += 65; // User asked for a station -> strongly boost physical train station
        const inItaly = isCoordInItaly(meta.lat, meta.lon);
        const isForeignFeed = Boolean(cfg.country && cfg.country !== 'IT');
        if (isForeignFeed && inItaly && !hasExplicitCityMatch) {
          score -= 65;
        } else if (feedId === 'italia-trenitalia') {
          score += 24;
        } else if (feedId === 'lombardia-trenord') {
          score += 18;
        } else if (feedId === 'italia-italo') {
          score += 12;
        } else if (cfg.country === 'IT') {
          score += 18;
        }
      } else if (resolvedVehicleType === 'metro') {
        score += nameNorm.includes(normQ) ? 26 : 18;
        if (queryHasStationToken && metaIsStation) score += 25;
      } else {
        if (queryHasStationToken && !metaIsStation) {
          score -= 35;
        }
      }
      if (metaIsStation || (meta.desc && /metro|stazione|fs|rail/i.test(`${meta.name} ${meta.desc}`))) {
        score += 10;
      }

      if (lat !== undefined && lon !== undefined && !hasExplicitCityMatch) {
        const distKm = haversineDistanceMeters(lat, lon, meta.lat, meta.lon) / 1000;
        if (distKm < 12) score += 24;
        else if (distKm < 35) score += 10;
        score -= Math.min(48, distKm * 0.45);
      }

      const pinObj: MapStopPin = {
        stopId,
        stopCode: meta.code,
        stopName: meta.name,
        desc: meta.desc,
        feedId,
        city: cfg?.city,
        operator: cfg?.operator,
        vehicleType: resolvedVehicleType,
        ...(resolvedVehicleTypes && resolvedVehicleTypes.length > 1
          ? { vehicleTypes: resolvedVehicleTypes }
          : {}),
        lat: meta.lat,
        lon: meta.lon,
      };
      if (allTokensMatch) {
        matches.push({ pin: pinObj, score });
      } else {
        partialMatches.push({ pin: pinObj, score });
      }
    };

    // 1. Ultra-fast SQLite indexed search (FTS5 BM25 + GTFS stop_modes)
    const sqliteScanned = new Set<string>();
    if (this.sqliteStore.enabled) {
      const sqlFeeds = new Set<string>([...feedsToEnsure, ...PRIORITY_PREWARM_FEED_IDS]);
      const modePriority: Record<VehicleType, number> = {
        train: 0,
        metro: 1,
        tram: 2,
        bus: 3,
        ship: 4,
        aircraft: 5,
      };
      for (const feedId of sqlFeeds) {
        if (this.isRedundantOverlayFeed(feedId)) continue;
        const cfg = this.feedsById.get(feedId);
        if (!cfg || !this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl)) continue;
        sqliteScanned.add(feedId);
        const feedContext = `${normalizeStopName(cfg.city)} ${normalizeStopName(cfg.operator)} ${normalizeStopName(feedId)}`;
        const feedContextWords = new Set(feedContext.split(/\s+/).filter(Boolean));
        const feedMatchedTokens = tokens.filter((t) => t.length >= 2 && feedContextWords.has(t));
        const hasExplicitCityMatch = feedMatchedTokens.length > 0;
        const stopTokens = tokens.filter(
          (t) => !STATION_INDICATOR_TOKENS.has(t) && !feedContextWords.has(t),
        );
        const ftsQuery = (stopTokens.length > 0 ? stopTokens : tokens).join(' ');
        const sqlRows = this.sqliteStore.searchStops(feedId, ftsQuery, rawLower, 80);
        if (!sqlRows) continue;
        for (const { stopId, meta, isMetro, routeTypes, bm25Rank } of sqlRows) {
          if (/:(platform:|p:)/i.test(stopId)) continue;
          const overrides = this.stopTypeOverrides.get(feedId);
          const baseId = RouteService.canonicalStationBaseId(stopId);
          const override = overrides?.get(stopId) ?? overrides?.get(baseId);
          const modeSet = new Set<VehicleType>();
          if (override) modeSet.add(override);
          if (isMetro) modeSet.add('metro');
          if (routeTypes && routeTypes.length > 0) {
            for (const rt of routeTypes) {
              const mapped = mapGtfsRouteTypeToVehicleType(rt);
              if (mapped) modeSet.add(mapped);
            }
          }
          const vehicleTypes = Array.from(modeSet).sort(
            (a, b) => (modePriority[a] ?? 9) - (modePriority[b] ?? 9),
          );
          const resolvedVehicleType: VehicleType =
            override ??
            vehicleTypes[0] ??
            (isMetro ? 'metro' : this.resolveStopVehicleType(feedId, stopId, meta.name, cfg));
          scoreStopCandidate(
            feedId,
            stopId,
            meta,
            cfg,
            resolvedVehicleType,
            feedContext,
            hasExplicitCityMatch,
            vehicleTypes,
            bm25Rank,
          );
        }
      }
    }

    // 2. Fallback scan for feeds already warm in RAM staticCache
    for (const [feedId, idx] of this.staticCache) {
      if (sqliteScanned.has(feedId) || this.isRedundantOverlayFeed(feedId)) continue;
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;

      const feedContext = `${normalizeStopName(cfg.city)} ${normalizeStopName(cfg.operator)} ${normalizeStopName(feedId)}`;
      const feedContextWords = new Set(feedContext.split(/\s+/).filter(Boolean));
      const feedMatchedTokens = tokens.filter((t) => t.length >= 2 && feedContextWords.has(t));
      const hasExplicitCityMatch = feedMatchedTokens.length > 0;

      for (const [stopId, meta] of idx.stops) {
        if (/:(platform:|p:)/i.test(stopId)) continue;
        const baseId = RouteService.canonicalStationBaseId(stopId);
        if ((meta.locationType === 1 || /:station$/i.test(stopId)) && baseId !== stopId && idx.stops.has(baseId)) {
          continue;
        }
        const resolvedVehicleType = this.resolveStopVehicleType(feedId, stopId, meta.name, cfg, idx);
        scoreStopCandidate(
          feedId,
          stopId,
          meta,
          cfg,
          resolvedVehicleType,
          feedContext,
          hasExplicitCityMatch,
        );
      }
    }

    // Fuzzy typo-tolerant fallback when strict token search returns fewer than requested
    if (matches.length < limit && normQ.length >= 4) {
      const seenCandidateIds = new Set(matches.map((m) => `${m.pin.feedId}:${m.pin.stopId}`));
      for (const [feedId, idx] of this.staticCache) {
        if (this.isRedundantOverlayFeed(feedId)) continue;
        const cfg = this.feedsById.get(feedId);
        if (!cfg) continue;
        for (const [stopId, meta] of idx.stops) {
          if (/:(platform:|p:)/i.test(stopId)) continue;
          if (seenCandidateIds.has(`${feedId}:${stopId}`)) continue;
          const nameNorm = normalizeStopName(meta.name);
          const sim = bigramDiceSimilarity(normQ, nameNorm);
          if (sim < 0.56) continue;
          const resolvedVehicleType = this.resolveStopVehicleType(feedId, stopId, meta.name, cfg, idx);
          let fuzzyScore = sim * 75;
          if (lat !== undefined && lon !== undefined) {
            const distKm = haversineDistanceMeters(lat, lon, meta.lat, meta.lon) / 1000;
            if (distKm < 12) fuzzyScore += 24;
            else if (distKm < 35) fuzzyScore += 10;
            fuzzyScore -= Math.min(48, distKm * 0.45);
          }
          matches.push({
            pin: {
              stopId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              city: cfg.city,
              operator: cfg.operator,
              vehicleType: resolvedVehicleType,
              lat: meta.lat,
              lon: meta.lon,
            },
            score: fuzzyScore,
          });
        }
      }
    }

    matches.sort((a, b) => b.score - a.score);

    if (matches.length < limit && partialMatches.length > 0) {
      partialMatches.sort((a, b) => b.score - a.score);
      const existingKeys = new Set(matches.map((m) => `${m.pin.feedId}:${m.pin.stopId}`));
      for (const pm of partialMatches) {
        const k = `${pm.pin.feedId}:${pm.pin.stopId}`;
        if (existingKeys.has(k)) continue;
        existingKeys.add(k);
        matches.push(pm);
        if (matches.length >= limit * 3) break;
      }
    }

    const stripPolePrefix = (raw: string): string =>
      normalizeStopName(raw.replace(/^(?:fermata|stop|palina)\s+\d+\s*[-–:]?\s*/i, ''));

    const canonicalTrainName = (raw: string): string =>
      stripPolePrefix(raw.replace(/\s*\([^)]*\)\s*/g, ' '));

    const nativeTrainPriority = (pin: MapStopPin): number => {
      if (!isCoordInItaly(pin.lat, pin.lon)) return 1;
      if (pin.feedId === 'italia-trenitalia') return 4;
      const cfg = this.feedsById.get(pin.feedId);
      if (pin.feedId === 'italia-italo') return 2;
      if (cfg?.country === 'IT') return 3;
      return 0;
    };

    // Deduplicate identical/twin stop poles within ~320m (e.g. multiple GTT bus poles "Fermata 252/253 - PORTA NUOVA")
    // and cross-border rail overlays (e.g. de-db-fv / italia-italo vs italia-trenitalia on the same station within 450m)
    const deduped: MapStopPin[] = [];
    for (const { pin } of matches) {
      const isTrainPin = pin.vehicleType === 'train';
      const strippedPin = isTrainPin ? canonicalTrainName(pin.stopName) : stripPolePrefix(pin.stopName);
      const existingIdx = deduped.findIndex((p) => {
        const bothTrain = p.vehicleType === 'train' && isTrainPin;
        const strippedExisting = bothTrain
          ? canonicalTrainName(p.stopName)
          : stripPolePrefix(p.stopName);
        if (!strippedPin || strippedExisting !== strippedPin) return false;
        const dist = haversineDistanceMeters(p.lat, p.lon, pin.lat, pin.lon);
        if (bothTrain) return dist < 450;
        return p.feedId === pin.feedId && p.vehicleType === pin.vehicleType && dist < 320;
      });
      if (existingIdx >= 0) {
        const existing = deduped[existingIdx];
        if (existing.vehicleType === 'train' && isTrainPin) {
          if (nativeTrainPriority(pin) > nativeTrainPriority(existing)) {
            deduped[existingIdx] = {
              ...pin,
              twinCount: (existing.twinCount ?? 1) + 1,
            };
            continue;
          }
        }
        existing.twinCount = (existing.twinCount ?? 1) + 1;
        continue;
      }
      deduped.push(pin);
      if (deduped.length >= limit) break;
    }

    return deduped;
  }

  /**
   * Searches transit lines/routes across static GTFS routes and active live vehicles.
   */
  async searchRoutes(
    query: string,
    lat?: number,
    lon?: number,
    limit = 8,
  ): Promise<LineSearchResult[]> {
    const rawNorm = normalizeStopName(query);
    if (rawNorm.length < 1) return [];
    const tokens = rawNorm
      .replace(/^(linea|line|bus|tram|metro|treno|train)\s+/i, '')
      .trim()
      .split(/\s+/)
      .filter(Boolean);
    if (tokens.length === 0) return [];

    // Lazy-load matching city feeds if a city name is included
    const feedsToLoad: TransitFeedConfig[] = [];
    for (const [fid, cfg] of this.feedsById) {
      if (this.isRedundantOverlayFeed(fid)) continue;
      const cityNorm = normalizeStopName(cfg.city);
      if (tokens.some((t) => t.length >= 3 && cityNorm.includes(t)) && !this.staticCache.has(cfg.id)) {
        feedsToLoad.push(cfg);
      }
    }
    if (lat !== undefined && lon !== undefined) {
      for (const fid of this.discoverFeedsForBBox({
        minLat: lat - 0.12,
        maxLat: lat + 0.12,
        minLon: lon - 0.15,
        maxLon: lon + 0.15,
      }).slice(0, 4)) {
        const cfg = this.feedsById.get(fid);
        if (cfg && !this.staticCache.has(fid) && !feedsToLoad.includes(cfg)) {
          feedsToLoad.push(cfg);
        }
      }
    }
    if (feedsToLoad.length > 0) {
      await Promise.all(
        feedsToLoad.slice(0, 6).map((cfg) => {
          if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) {
            return Promise.resolve(null);
          }
          return raceWithTimeout(this.loadStaticIndex(cfg), 450, null);
        }),
      );
    }

    // Count live vehicles by (feedId + clean line)
    const liveCounts = new Map<string, { count: number; lat: number; lon: number }>();
    for (const v of this.store.queryBBox(
      { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 },
      ['train', 'metro', 'tram', 'bus'],
      60_000,
    )) {
      if (v.type === 'aircraft' || v.type === 'ship') continue;
      const src = v.meta?.source || v.id.split(':')[0];
      const lineKey = (v.meta?.routeId || v.callsign || '').trim().toUpperCase();
      if (!src || !lineKey) continue;
      const k = `${src}|${lineKey}`;
      const cur = liveCounts.get(k);
      if (cur) {
        cur.count++;
      } else {
        liveCounts.set(k, { count: 1, lat: v.lat, lon: v.lon });
      }
    }

    const candidates: Array<{ item: LineSearchResult; score: number }> = [];
    const seen = new Set<string>();
    const mainToken = tokens[0];
    const queryNoPrefix = tokens.join(' ');

    const scoreRouteEntry = (
      feedId: string,
      cfg: TransitFeedConfig,
      cityNorm: string,
      opNorm: string,
      routeId: string,
      rMeta: { shortName: string; longName: string; routeType?: number },
      idx?: CompactGtfsIndex,
    ) => {
      const rawLine = rMeta.shortName?.trim() || routeId;
      const classified = cfg.classify ? cfg.classify(rawLine, rMeta.longName || '', rMeta.routeType) : undefined;
      const lineLabel = classified?.cleanRoute || rawLine;
      const vType =
        classified?.type ??
        (rMeta.routeType === 1 || rMeta.routeType === 401 || rMeta.routeType === 402
          ? 'metro'
          : rMeta.routeType === 0
            ? 'tram'
            : rMeta.routeType === 2 || (rMeta.routeType !== undefined && rMeta.routeType >= 100 && rMeta.routeType < 200)
              ? 'train'
              : cfg.defaultType);
      const lineNorm = normalizeStopName(lineLabel);
      const longNorm = normalizeStopName(rMeta.longName || '');
      const haystack = `${lineNorm} ${longNorm} ${cityNorm} ${opNorm}`;
      if (!tokens.every((t) => haystack.includes(t))) return;

      const dedupKey = `${feedId}|${lineLabel.toUpperCase()}`;
      if (seen.has(dedupKey)) return;
      seen.add(dedupKey);

      let score = 0;
      if (lineNorm === queryNoPrefix || lineNorm === mainToken) score += 110;
      else if (lineNorm.startsWith(mainToken)) score += 65;
      else if (longNorm.includes(queryNoPrefix)) score += 45;
      else score += 25;

      if (tokens.some((t) => t.length >= 3 && cityNorm.includes(t))) score += 22;

      const liveInfo = liveCounts.get(`${feedId}|${lineLabel.toUpperCase()}`);
      const liveCount = liveInfo?.count ?? 0;
      score += Math.min(20, liveCount * 3);

      let center: { lat: number; lon: number } | undefined = liveInfo
        ? { lat: liveInfo.lat, lon: liveInfo.lon }
        : undefined;
      if (!center && idx) {
        const trip =
          idx.routeFallbackTrips.get(`${routeId}:0`) ||
          idx.routeFallbackTrips.get(`${routeId}:1`) ||
          idx.routeFallbackTrips.get(routeId);
        if (trip?.shapeId) {
          const flat = idx.shapes.get(trip.shapeId);
          if (flat && flat.length >= 2) {
            const midIdx = Math.floor(flat.length / 4) * 2;
            center = { lat: flat[midIdx], lon: flat[midIdx + 1] };
          }
        }
      }
      if (center && lat !== undefined && lon !== undefined) {
        const distKm = haversineDistanceMeters(lat, lon, center.lat, center.lon) / 1000;
        score -= Math.min(28, distKm * 0.25);
      }

      candidates.push({
        item: {
          feedId,
          city: cfg.city,
          operator: cfg.operator,
          routeId,
          line: lineLabel,
          longName: rMeta.longName || undefined,
          vehicleType: vType,
          liveCount,
          center,
        },
        score,
      });
    };

    // 1. Ultra-fast SQLite route search (0 MB RAM, < 1ms per feed)
    const sqliteRouteScanned = new Set<string>();
    if (this.sqliteStore.enabled) {
      const sqlFeeds = new Set<string>([
        ...feedsToLoad.map((c) => c.id),
        ...PRIORITY_PREWARM_FEED_IDS,
      ]);
      for (const feedId of sqlFeeds) {
        if (this.isRedundantOverlayFeed(feedId)) continue;
        const cfg = this.feedsById.get(feedId);
        if (!cfg || !this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl)) continue;
        sqliteRouteScanned.add(feedId);
        const cityNorm = normalizeStopName(cfg.city);
        const opNorm = normalizeStopName(cfg.operator);
        const nonCityTok = tokens.find((t) => !cityNorm.includes(t) && !opNorm.includes(t));
        const filterTok = nonCityTok || mainToken;
        const sqlRoutes = this.sqliteStore.searchRoutes(
          feedId,
          filterTok,
          !nonCityTok,
          60,
        );
        if (!sqlRoutes) continue;
        for (const r of sqlRoutes) {
          scoreRouteEntry(feedId, cfg, cityNorm, opNorm, r.routeId, r.meta);
        }
      }
    }

    // 2. Fallback scan for feeds loaded in RAM staticCache
    for (const [feedId, idx] of this.staticCache) {
      if (sqliteRouteScanned.has(feedId) || this.isRedundantOverlayFeed(feedId)) continue;
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;
      const cityNorm = normalizeStopName(cfg.city);
      const opNorm = normalizeStopName(cfg.operator);

      for (const [routeId, rMeta] of idx.routes) {
        scoreRouteEntry(feedId, cfg, cityNorm, opNorm, routeId, rMeta, idx);
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    return candidates.slice(0, limit).map((c) => c.item);
  }

  /**
   * Returns nearby stops sorted by distance around (lat, lon), ensuring static feeds for the area are loaded.
   */
  async findStopsNear(
    lat: number,
    lon: number,
    maxRadiusMeters = 900,
    limit = 16,
    options?: {
      includeNationalRail?: boolean;
      urbanRadiusMeters?: number;
      keepAllDirections?: boolean;
    },
  ): Promise<Array<MapStopPin & { distanceMeters: number }>> {
    const degLat = Math.max(0.02, maxRadiusMeters / 111_000);
    const degLon = Math.max(0.03, maxRadiusMeters / 75_000);
    const feedIds = new Set<string>(
      this.discoverFeedsForBBox({
        minLat: lat - degLat,
        maxLat: lat + degLat,
        minLon: lon - degLon,
        maxLon: lon + degLon,
      }),
    );
    if (options?.includeNationalRail) {
      for (const railId of ['italia-trenitalia', 'italia-italo', 'fr-sncf', 'fr-trenitalia']) {
        if (this.feedsById.has(railId)) feedIds.add(railId);
      }
      for (const [fid, fCfg] of this.feedsById) {
        if (isIntercityCoachFeed(fid, fCfg)) feedIds.add(fid);
      }
    }

    const limitedFeedIds = Array.from(feedIds).slice(0, 24);
    const sqliteFeedIds = new Set<string>();
    const nonSqliteConfigs: TransitFeedConfig[] = [];
    for (const fid of limitedFeedIds) {
      const cfg = this.feedsById.get(fid);
      if (!cfg) continue;
      if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(fid, cfg.staticGtfsUrl)) {
        sqliteFeedIds.add(fid);
      } else {
        nonSqliteConfigs.push(cfg);
      }
    }

    if (nonSqliteConfigs.length > 0) {
      await Promise.all(nonSqliteConfigs.map((cfg) => this.loadStaticIndex(cfg)));
    }

    const urbanCap = options?.urbanRadiusMeters ?? maxRadiusMeters;
    const rawList: Array<MapStopPin & { distanceMeters: number }> = [];
    const modePriority: Record<VehicleType, number> = {
      train: 0,
      metro: 1,
      tram: 2,
      bus: 3,
      ship: 4,
      aircraft: 5,
    };

    for (const feedId of limitedFeedIds) {
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;
      const isCoach = isIntercityCoachFeed(feedId, cfg);

      if (sqliteFeedIds.has(feedId)) {
        const rows = this.sqliteStore.queryStopsInBBox(
          feedId,
          lat - degLat * 1.2,
          lat + degLat * 1.2,
          lon - degLon * 1.2,
          lon + degLon * 1.2,
        );
        if (rows) {
          const overrides = this.stopTypeOverrides.get(feedId);
          const rowStopIdSet = new Set(rows.map((r) => r.stopId));
          for (const { stopId, meta, isMetro, routeTypes } of rows) {
            if (/:(platform:|p:)/i.test(stopId)) continue;
            const baseId = RouteService.canonicalStationBaseId(stopId);
            if (
              (meta.locationType === 1 || /:station$/i.test(stopId)) &&
              baseId !== stopId &&
              (rowStopIdSet.has(baseId) || this.sqliteStore.getStop(feedId, baseId))
            ) {
              continue;
            }
            const d = haversineDistanceMeters(lat, lon, meta.lat, meta.lon);
            if (d > maxRadiusMeters) continue;

            const override = overrides?.get(stopId) ?? overrides?.get(baseId);
            const modeSet = new Set<VehicleType>();
            if (override) modeSet.add(override);
            if (isMetro) modeSet.add('metro');
            if (routeTypes && routeTypes.length > 0) {
              for (const rt of routeTypes) {
                const mapped = mapGtfsRouteTypeToVehicleType(rt);
                if (mapped) modeSet.add(mapped);
              }
            }
            const vehicleTypes = Array.from(modeSet).sort(
              (a, b) => (modePriority[a] ?? 9) - (modePriority[b] ?? 9),
            );
            const vType: VehicleType =
              override ?? vehicleTypes[0] ?? (isMetro ? 'metro' : cfg.defaultType);
            if (vType !== 'train' && !isCoach && d > urbanCap) continue;

            rawList.push({
              stopId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              vehicleType: vType,
              ...(vehicleTypes.length > 1 ? { vehicleTypes } : {}),
              lat: meta.lat,
              lon: meta.lon,
              distanceMeters: Math.round(d),
            });
          }
          continue;
        }
      }

      const idx = this.staticCache.get(feedId);
      if (!idx) continue;

      for (const [stopId, meta] of idx.stops) {
        if (/:(platform:|p:)/i.test(stopId)) continue;
        const baseId = RouteService.canonicalStationBaseId(stopId);
        if ((meta.locationType === 1 || /:station$/i.test(stopId)) && baseId !== stopId && idx.stops.has(baseId)) {
          continue;
        }
        if (Math.abs(meta.lat - lat) > degLat * 1.2 || Math.abs(meta.lon - lon) > degLon * 1.2) continue;
        const d = haversineDistanceMeters(lat, lon, meta.lat, meta.lon);
        if (d > maxRadiusMeters) continue;

        const vType = this.resolveStopVehicleType(feedId, stopId, meta.name, cfg, idx);
        if (vType !== 'train' && !isCoach && d > urbanCap) continue;

        rawList.push({
          stopId,
          stopCode: meta.code,
          stopName: meta.name,
          desc: meta.desc,
          feedId,
          vehicleType: vType,
          lat: meta.lat,
          lon: meta.lon,
          distanceMeters: Math.round(d),
        });
      }
    }

    rawList.sort((a, b) => a.distanceMeters - b.distanceMeters);

    const dedupPush = (
      target: Array<MapStopPin & { distanceMeters: number }>,
      item: MapStopPin & { distanceMeters: number },
    ): boolean => {
      const dup = options?.keepAllDirections
        ? target.some((p) => p.feedId === item.feedId && p.stopId === item.stopId)
        : target.some(
            (p) =>
              p.feedId === item.feedId &&
              p.vehicleType === item.vehicleType &&
              normalizeStopName(p.stopName) === normalizeStopName(item.stopName) &&
              haversineDistanceMeters(p.lat, p.lon, item.lat, item.lon) < 70,
          );
      if (dup) return false;
      target.push(item);
      return true;
    };

    const picked: Array<MapStopPin & { distanceMeters: number }> = [];
    // Reserve dedicated hub slots for railway stations and metro stops so dense bus grids
    // never crowd out national rail or metro connections during A->B planning.
    if (options?.includeNationalRail || limit >= 10) {
      // Round-robin train stops across all rail feeds so dense local feeds (e.g. fr-transilien/fr-sncf)
      // never crowd out international/national rail operators (e.g. italia-trenitalia at Paris Gare de Lyon).
      const railQuota = options?.includeNationalRail
        ? maxRadiusMeters < 6_000
          ? 2
          : Math.min(12, Math.ceil(limit / 2))
        : 2;
      const railByFeed = new Map<string, Array<MapStopPin & { distanceMeters: number }>>();
      for (const item of rawList) {
        if (item.vehicleType !== 'train') continue;
        let bucket = railByFeed.get(item.feedId);
        if (!bucket) {
          bucket = [];
          railByFeed.set(item.feedId, bucket);
        }
        bucket.push(item);
      }
      const railFeedBuckets = Array.from(railByFeed.values());
      let railAdded = 0;
      let railRound = 0;
      while (railAdded < railQuota) {
        let addedInRound = false;
        for (const bucket of railFeedBuckets) {
          if (railRound >= bucket.length) continue;
          if (dedupPush(picked, bucket[railRound])) {
            railAdded++;
            addedInRound = true;
            if (railAdded >= railQuota) break;
          }
        }
        if (!addedInRound) break;
        railRound++;
      }

      let metroAdded = 0;
      const metroQuota = options?.keepAllDirections
        ? Math.min(8, Math.ceil(limit / 4))
        : Math.min(3, Math.ceil(limit / 4));
      for (const item of rawList) {
        if (item.vehicleType !== 'metro') continue;
        if (dedupPush(picked, item)) {
          metroAdded++;
          if (metroAdded >= metroQuota) break;
        }
      }

      let tramAdded = 0;
      const tramQuota = options?.keepAllDirections
        ? Math.min(8, Math.ceil(limit / 6))
        : Math.min(4, Math.ceil(limit / 8));
      for (const item of rawList) {
        if (item.vehicleType !== 'tram') continue;
        if (dedupPush(picked, item)) {
          tramAdded++;
          if (tramAdded >= tramQuota) break;
        }
      }

      // Dedicated intercity coach reservation (e.g. FlixBus terminals) so dense urban grids never evict them.
      let coachAdded = 0;
      const coachQuota = options?.includeNationalRail ? 4 : 2;
      for (const item of rawList) {
        if (!isIntercityCoachFeed(item.feedId, this.feedsById.get(item.feedId))) continue;
        if (dedupPush(picked, item)) {
          coachAdded++;
          if (coachAdded >= coachQuota) break;
        }
      }
    }

    for (const item of rawList) {
      if (picked.length >= limit) break;
      dedupPush(picked, item);
    }

    picked.sort((a, b) => a.distanceMeters - b.distanceMeters);
    return picked;
  }

  /**
   * Computes direct and 1-transfer GTFS + RT public transit itineraries between two coordinates.
   */
  /**
   * Computes direct, 1-transfer, and urban<->rail synchronized GTFS + RT itineraries
   * with live delay/early coincidence checks and automatic backup recovery.
   */
  async queryTransitItineraries(
    from: TripPlannerPoint,
    to: TripPlannerPoint,
    departureMs: number,
    options?: { railOnly?: boolean; maxOptions?: number; arriveByMs?: number },
  ): Promise<TripOption[]> {
    const straightDistM = haversineDistanceMeters(from.lat, from.lon, to.lat, to.lon);
    if (straightDistM < 80) return [];
    const arriveByMs = options?.arriveByMs;
    const isLongTrip = straightDistM >= 12_000;
    const isIntercity = straightDistM >= 35_000;
    const includeRail = isLongTrip || straightDistM >= 4_500;
    const originRadius = isIntercity ? 15_000 : isLongTrip ? 5_500 : includeRail ? 3_600 : 1_250;
    const destRadius = isIntercity ? 15_000 : isLongTrip ? 5_500 : includeRail ? 3_600 : 1_250;
    const urbanCap = isLongTrip ? 1_450 : 1_250;

    // When planning by target arrival time ("Arriva entro le..."), anchor search earlier
    const effectiveDepMs =
      arriveByMs !== undefined
        ? arriveByMs - (isLongTrip ? 240 : 120) * 60_000
        : departureMs;

    const [nearOriginRaw, nearDestRaw] = await Promise.all([
      this.findStopsNear(from.lat, from.lon, originRadius, 56, {
        includeNationalRail: includeRail,
        urbanRadiusMeters: urbanCap,
        keepAllDirections: true,
      }),
      this.findStopsNear(to.lat, to.lon, destRadius, 56, {
        includeNationalRail: includeRail,
        urbanRadiusMeters: urbanCap,
        keepAllDirections: true,
      }),
    ]);

    const cleanRailEndpointKey = (raw: string): string =>
      expandItalianStopQuery(
        normalizeBasePlaceName(
          raw.replace(/\s*\([^)]*\)\s*$/g, '').replace(/[·•|].*$/g, ''),
        ),
      )
        .replace(/\b(?:santa|sant|san|s)\b/g, 's')
        .replace(/\bc\s+le\b/g, 'centrale')
        .replace(/\bp\s+ta\b/g, 'porta')
        .replace(/\s+/g, ' ')
        .trim();

    const lockNamedRailEndpoint = <T extends { feedId: string; stopName: string; vehicleType?: string; distanceMeters: number }>(
      point: TripPlannerPoint,
      stops: T[],
    ): T[] => {
      if (!point.name) return stops;
      const targetKey = cleanRailEndpointKey(point.name);
      if (targetKey.length < 4) return stops;
      const targetTokens = targetKey.split(' ').filter((t) => t.length >= 2);
      const matchesStation = (stopName: string): boolean => {
        const sKey = cleanRailEndpointKey(stopName);
        if (!sKey) return false;
        if (sKey === targetKey) return true;
        if (targetTokens.length >= 2) {
          return sKey.includes(targetKey) || targetKey.includes(sKey);
        }
        return false;
      };
      const matchedRailFeeds = new Set(
        stops
          .filter((s) => s.vehicleType === 'train' && s.distanceMeters <= 450 && matchesStation(s.stopName))
          .map((s) => s.feedId),
      );
      if (matchedRailFeeds.size === 0) return stops;
      return stops.filter(
        (s) =>
          s.vehicleType !== 'train' ||
          !matchedRailFeeds.has(s.feedId) ||
          (s.distanceMeters <= 550 && matchesStation(s.stopName)),
      );
    };

    const nearOrigin = lockNamedRailEndpoint(
      from,
      options?.railOnly
        ? nearOriginRaw.filter((s) => s.vehicleType === 'train')
        : nearOriginRaw,
    );
    const nearDest = lockNamedRailEndpoint(
      to,
      options?.railOnly
        ? nearDestRaw.filter((s) => s.vehicleType === 'train')
        : nearDestRaw,
    );

    if (nearOrigin.length === 0 || nearDest.length === 0) return [];

    // Cross-request LRU cache combining in-RAM staticCache + lazy SQLite views (TTL 10m, max 32 feeds)
    const LAZY_INDEX_TTL_MS = 10 * 60_000;
    const SERVICE_CACHE_TTL_MS = 10 * 60_000;
    const perQueryIdxMiss = new Set<string>();
    const getIndexForFeed = (feedId: string, cfg?: TransitFeedConfig): CompactGtfsIndex | undefined => {
      const mem = this.staticCache.get(feedId);
      if (mem) return mem;
      const cachedLazy = this.lazyIndexCache.get(feedId);
      if (cachedLazy && Date.now() - cachedLazy.createdAt < LAZY_INDEX_TTL_MS) {
        return cachedLazy.idx;
      }
      if (perQueryIdxMiss.has(feedId)) return undefined;
      if (this.sqliteStore.enabled) {
        const effCfg = cfg ?? this.feedsById.get(feedId);
        const view = this.sqliteStore.createLazyIndexView(feedId, effCfg?.staticGtfsUrl);
        if (view) {
          setBoundedLru(this.lazyIndexCache, feedId, { idx: view, createdAt: Date.now() }, 32);
          return view;
        }
      }
      perQueryIdxMiss.add(feedId);
      return undefined;
    };

    const getCachedDayServices = (
      feedId: string,
      idx: CompactGtfsIndex | undefined,
      yyyymmdd: string,
      weekdayIdx: number,
    ): { active: Set<string> | null; expired: Set<string> | null } => {
      if (!idx) return { active: null, expired: null };
      const key = `${feedId}|${yyyymmdd}|${weekdayIdx}`;
      const now = Date.now();
      const cached = this.activeServiceCache.get(key);
      if (cached && cached.expiresAt > now) return cached;
      const active = getActiveServiceIdsWithFallback(idx, yyyymmdd, weekdayIdx);
      const expired =
        active !== null ? getExpiredSubscheduleServiceIds(idx, yyyymmdd, weekdayIdx) : null;
      const entry = { active, expired, expiresAt: now + SERVICE_CACHE_TTL_MS };
      setBoundedLru(this.activeServiceCache, key, entry, 256);
      return entry;
    };

    const prefetchedStopsByFeed = new Map<string, Map<string, GtfsStopMeta>>();
    const getStopFast = (
      feedId: string,
      stopId: string,
      idx?: CompactGtfsIndex,
    ): GtfsStopMeta | undefined => {
      const prefetched = prefetchedStopsByFeed.get(feedId);
      if (prefetched?.has(stopId)) return prefetched.get(stopId);
      return idx?.stops.get(stopId);
    };

    // Fetch live Viaggiatreno station hints with strict 400ms cap & max 2 stations/side (S2)
    const isLiveQueryWindow = effectiveDepMs <= Date.now() + 5 * 3600_000;
    const railHintsByStopName = new Map<string, Map<string, ViaggiatrenoTrainHint>>();
    const hasOriginRail = nearOrigin.some((s) => s.vehicleType === 'train');
    if (
      isLiveQueryWindow &&
      this.allowViaggiatreno &&
      (hasOriginRail || straightDistM >= 4_500) &&
      from.lat >= 35 &&
      from.lat <= 48 &&
      from.lon >= 6 &&
      from.lon <= 19
    ) {
      const originRailNames = new Set<string>();
      for (const st of nearOrigin) {
        if (st.vehicleType === 'train' && originRailNames.size < 2) {
          originRailNames.add(st.stopName);
        }
      }
      const destRailNames = new Set<string>();
      for (const st of nearDest) {
        if (st.vehicleType === 'train' && destRailNames.size < 2) {
          destRailNames.add(st.stopName);
        }
      }
      const railNames = new Set<string>([...originRailNames, ...destRailNames]);
      if (railNames.size > 0) {
        await raceWithTimeout(
          Promise.all(
            Array.from(railNames).map(async (stName) => {
              const hints = await this.viaggiatreno.getStationTrainHints(stName).catch(() => new Map());
              if (hints.size > 0) railHintsByStopName.set(stName, hints);
            }),
          ),
          400,
          [],
        );
      }
    }

    let windowEndMs =
      arriveByMs !== undefined
        ? arriveByMs
        : effectiveDepMs + (isLongTrip ? 240 : 150) * 60_000;

    interface SchedStopHit {
      stop: MapStopPin & { distanceMeters: number };
      feedId: string;
      cfg: TransitFeedConfig;
      tripId: string;
      routeId: string;
      line: string;
      operator: string;
      vehicleType: VehicleType;
      headsign: string;
      timeMs: number;
      scheduledMs: number;
      delaySec?: number;
      seq?: number;
      isLive: boolean;
      vehicleId?: string;
      shapeId?: string;
      platformLabel?: string;
      scheduledPlatform?: string;
      confirmedPlatform?: string;
      isPlatformConfirmed?: boolean;
    }

    const isLongDistanceRailLine = (
      feedId: string,
      line: string,
      vehicleType: VehicleType,
    ): boolean =>
      vehicleType === 'train' &&
      (feedId === 'italia-italo' ||
        /^(?:FR|FA|FB|AV|IC|ICN|EC|EN|ITA|NTV|ITALO|TGV|FRECCIA)\b/i.test(line.trim()));

    const filterUrbanLongDistance = straightDistM < 18_000 && !options?.railOnly;

    const applyRailLiveHint = (hit: SchedStopHit): boolean => {
      if (!isLiveQueryWindow || hit.vehicleType !== 'train') return true;
      // Do not apply live board hints to trips scheduled > 8h past the requested departure window (e.g. tomorrow morning)
      if (hit.scheduledMs > effectiveDepMs + 8 * 3600_000) return true;
      const hints = railHintsByStopName.get(hit.stop.stopName);
      if (!hints || hints.size === 0) return true;
      const hint = matchViaggiatrenoHint(hints, {
        line: hit.line,
        tripId: hit.tripId,
        scheduledTimeMs: hit.scheduledMs,
        feedId: hit.feedId,
        operator: hit.operator,
      });
      if (!hint) {
        // Never blindly discard unmatched trains: Viaggiatreno station boards only cover
        // ~60 min ahead on RFI infrastructure and frequently omit or mismatch Italo trips.
        return true;
      }
      // Avoid Trenitalia hint collision on Italo trips when only random digits in tripId matched
      if (
        (hit.feedId === 'italia-italo' || /italo/i.test(hit.operator)) &&
        hint.category &&
        !/^(AV|ITA|NTV|ITALO)$/i.test(hint.category)
      ) {
        return true;
      }
      // Reject wrong-train/wrong-day hint if scheduled clock differs by more than 25 min
      if (
        hint.scheduledTimeMs !== undefined &&
        Math.abs(hint.scheduledTimeMs - hit.scheduledMs) > 25 * 60_000
      ) {
        return true;
      }
      if (hint.cancelled) return false;
      if (hint.confirmedPlatform) {
        hit.confirmedPlatform = hint.confirmedPlatform;
        hit.platformLabel = hint.confirmedPlatform;
        hit.isPlatformConfirmed = true;
      }
      if (hint.scheduledPlatform) {
        hit.scheduledPlatform = hint.scheduledPlatform;
        if (!hit.confirmedPlatform) {
          hit.platformLabel = hint.scheduledPlatform;
          hit.isPlatformConfirmed = false;
        }
      } else if (!hit.platformLabel && hint.platform) {
        hit.platformLabel = /^bin/i.test(hint.platform) ? hint.platform : `Bin. ${hint.platform}`;
        hit.isPlatformConfirmed = hint.isPlatformConfirmed ?? true;
      }
      if (hint.category && /^(?:TRAIN|REG|R|TRENO)$/i.test(hit.line.trim())) {
        hit.line = hint.category;
      }
      if (typeof hint.delaySec === 'number' && Math.abs(hint.delaySec) <= 4 * 3600) {
        if (typeof hit.delaySec !== 'number' || (hint.delaySec !== 0 && !hit.isLive)) {
          hit.delaySec = hint.delaySec;
          hit.timeMs = hit.scheduledMs + hint.delaySec * 1000;
          hit.isLive = true;
        }
      }
      return true;
    };

    // Build live vehicles index ONCE per query instead of scanning all vehicles per feed (S4)
    const vehiclesByFeedAndTrip = new Map<string, Map<string, VehicleRecord>>();
    for (const v of this.store.queryBBox(
      { minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 },
      ['train', 'metro', 'tram', 'bus', 'ship'],
      60_000,
    )) {
      if (!v.meta?.tripId) continue;
      const vFeed = v.meta.source || v.id.split(':')[0];
      let map = vehiclesByFeedAndTrip.get(vFeed);
      if (!map) {
        map = new Map<string, VehicleRecord>();
        vehiclesByFeedAndTrip.set(vFeed, map);
      }
      map.set(v.meta.tripId, v);
    }

    const collectWindowHits = async (
      stops: Array<MapStopPin & { distanceMeters: number }>,
      minMs: number,
      maxMs: number,
    ): Promise<SchedStopHit[]> => {
      const byFeed = new Map<string, Array<MapStopPin & { distanceMeters: number }>>();
      for (const s of stops) {
        let arr = byFeed.get(s.feedId);
        if (!arr) {
          arr = [];
          byFeed.set(s.feedId, arr);
        }
        arr.push(s);
      }

      const hits: SchedStopHit[] = [];
      const feedTasks = Array.from(byFeed.entries()).map(async ([feedId, stopList]) => {
        try {
        const cfg = this.feedsById.get(feedId);
        if (!cfg) return;
        const hasSqlite =
          this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl);
        const [idx, tuFeed] = hasSqlite
          ? [
              this.staticCache.get(feedId) ?? getIndexForFeed(feedId, cfg),
              isLiveQueryWindow ? await this.loadTripUpdatesFast(cfg, 300) : null,
            ]
          : await Promise.all([
              this.loadStaticIndex(cfg),
              isLiveQueryWindow ? this.loadTripUpdatesFast(cfg, 300) : Promise.resolve(null),
            ]);
        const stopMap = new Map(stopList.map((s) => [s.stopId, s]));
        const seenFeedTripStop = new Set<string>();

        const schedProvider = this.scheduledStopProviders.get(feedId);
        const schedProviderCovered = new Set<string>();
        if (schedProvider) {
          const dayInfo = getZonedDayInfo(idx?.agencyTimezone, minMs);
          const probeTimes = [minMs];
          if (maxMs > dayInfo.midnightEpochMs + 82_800_000) {
            probeTimes.push(dayInfo.tomorrowMidnightEpochMs + 6 * 3600_000);
          }
          for (const st of stopList) {
            for (const probeMs of probeTimes) {
              const rows = schedProvider(st.stopId, feedId, probeMs);
              if (rows.length > 0) {
                schedProviderCovered.add(st.stopId);
              }
              for (const row of rows) {
                const tMs = row.realTimeMs ?? row.scheduledTimeMs;
                if (tMs === undefined || tMs < minMs || tMs > maxMs) continue;
                if (row.isCancelled) continue;
                const tid = row.tripId || `${feedId}:${st.stopId}:${tMs}`;
                if (/^NTV-\d{3,5}-\d{3,5}(?:-|$)/i.test(tid.trim())) continue;
                const k = `${st.stopId}|${tid}|${tMs}`;
                if (seenFeedTripStop.has(k)) continue;
                seenFeedTripStop.add(k);
                const tMeta = idx?.trips.get(tid);
                const candidate: SchedStopHit = {
                  stop: st,
                  feedId,
                  cfg,
                  tripId: tid,
                  routeId: tMeta?.routeId || row.line,
                  line: row.line,
                  operator: row.operator || cfg.operator,
                  vehicleType: row.vehicleType,
                  headsign: row.destination || tMeta?.headsign || '',
                  timeMs: tMs,
                  scheduledMs: row.scheduledTimeMs ?? tMs,
                  delaySec: row.delaySec,
                  isLive: Boolean(row.isLive),
                  vehicleId: row.vehicleId,
                  shapeId: tMeta?.shapeId,
                  platformLabel: row.platformLabel,
                };
                if (filterUrbanLongDistance && isLongDistanceRailLine(candidate.feedId, candidate.line, candidate.vehicleType)) {
                  continue;
                }
                if (applyRailLiveHint(candidate)) hits.push(candidate);
              }
            }
          }
        }

        const vehiclesByTrip = vehiclesByFeedAndTrip.get(feedId) ?? new Map<string, VehicleRecord>();

        // Static stop_times + RT overlay (spanning today and tomorrow when overnight windows cross midnight)
        const stopSet = new Set(
          stopList.filter((s) => !schedProviderCovered.has(s.stopId)).map((s) => s.stopId),
        );
        const dayInfo = getZonedDayInfo(idx?.agencyTimezone, minMs);
        const todaySvc = getCachedDayServices(feedId, idx ?? undefined, dayInfo.today, dayInfo.weekdayIdx);
        const activeTodaySet = todaySvc.active;
        let schedByStop: Map<string, Map<string, StaticStopArrivalEntry>> | null = null;
        const staticSeenTripAtStop = new Set<string>();
        if (stopSet.size > 0 && cfg.staticGtfsUrl && !cfg.staticGtfsUrl.startsWith('http://localhost')) {
          const daySpecs: Array<{
            midnightEpochMs: number;
            activeServices: Set<string> | null;
            expiredServices: Set<string> | null;
            isNextDay: boolean;
            yyyymmdd: string;
            weekdayIdx: number;
          }> = [
            {
              midnightEpochMs: dayInfo.midnightEpochMs,
              activeServices: activeTodaySet,
              expiredServices: todaySvc.expired,
              isNextDay: false,
              yyyymmdd: dayInfo.today,
              weekdayIdx: dayInfo.weekdayIdx,
            },
          ];
          if (maxMs > dayInfo.midnightEpochMs + 82_800_000) {
            const tomSvc = getCachedDayServices(feedId, idx ?? undefined, dayInfo.tomorrow, dayInfo.tomorrowWeekdayIdx);
            daySpecs.push({
              midnightEpochMs: dayInfo.tomorrowMidnightEpochMs,
              activeServices: tomSvc.active,
              expiredServices: tomSvc.expired,
              isNextDay: true,
              yyyymmdd: dayInfo.tomorrow,
              weekdayIdx: dayInfo.tomorrowWeekdayIdx,
            });
          }

          let usedWindowSqlite = false;
          if (hasSqlite) {
            const scanWindowRows = (
              st: MapStopPin & { distanceMeters: number },
              sid: string,
              rows: SqliteWindowStopDeparture[],
              midnightEpochMs: number,
              activeServices: Set<string> | null,
              isNextDay: boolean,
              nonLongDistanceOnly = false,
            ): { added: number; nonLongDistanceAdded: number } => {
              let added = 0;
              let nonLongDistanceAdded = 0;
              for (const row of rows) {
                const tid = row.tripId;
                staticSeenTripAtStop.add(`${sid}|${tid}`);
                if (isNextDay && row.sec >= 86400) continue;
                if (/^NTV-\d{3,5}-\d{3,5}(?:-|$)/i.test(tid.trim())) continue;
                if (activeServices && (!row.serviceId || !activeServices.has(row.serviceId))) {
                  continue;
                }
                const schedMs = midnightEpochMs + row.sec * 1000;
                const applyLive =
                  isLiveQueryWindow && !isNextDay && schedMs <= effectiveDepMs + 8 * 3600_000;
                const tuEntry = applyLive ? tuFeed?.byTripId.get(tid) : undefined;
                if (tuEntry?.isCancelled) continue;
                const tuMatch = tuEntry?.stopUpdates.find((u) => u.stopId === sid);
                const rawDelaySec = tuMatch?.delaySec ?? tuEntry?.delaySec;
                const delaySec =
                  typeof rawDelaySec === 'number' && Math.abs(rawDelaySec) <= 4 * 3600
                    ? rawDelaySec
                    : undefined;
                const validTuArr =
                  tuMatch?.arrivalTimeMs !== undefined &&
                  Math.abs(tuMatch.arrivalTimeMs - schedMs) <= 4 * 3600_000
                    ? tuMatch.arrivalTimeMs
                    : undefined;
                const rtMs =
                  validTuArr ??
                  (typeof delaySec === 'number' ? schedMs + delaySec * 1000 : schedMs);
                if (rtMs < minMs && schedMs < minMs) continue;
                if (rtMs > maxMs + 30 * 60_000) continue;
                if (rtMs > maxMs && schedMs > maxMs) continue;

                const rawShort = row.shortName || row.routeId || '?';
                const classified = cfg.classify
                  ? cfg.classify(rawShort, row.longName || '', row.routeType)
                  : undefined;
                const line = classified?.cleanRoute || rawShort;
                const vType = classified?.type ?? st.vehicleType ?? cfg.defaultType;
                const liveV = applyLive ? vehiclesByTrip.get(tid) : undefined;
                const isTrainMode =
                  vType === 'train' || liveV?.type === 'train' || cfg.defaultType === 'train';
                const rawTrainNum = isTrainMode
                  ? extractRailTrainNumberStructured({ tripId: tid })
                  : undefined;
                const displayLine =
                  rawTrainNum &&
                  /^(RV|FR|FA|FB|IC|ICN|EC|EN|SFM|REG|R)$/i.test(line.trim()) &&
                  !line.includes(rawTrainNum)
                    ? `${line.trim().toUpperCase()} ${rawTrainNum}`
                    : line;
                const k = `${sid}|${tid}|${schedMs}`;
                if (seenFeedTripStop.has(k)) continue;
                const isLdRail = isLongDistanceRailLine(feedId, displayLine, liveV?.type ?? vType);
                if (nonLongDistanceOnly && isLdRail) continue;
                seenFeedTripStop.add(k);
                seenFeedTripStop.add(`${sid}|${tid}`);

                const candidate: SchedStopHit = {
                  stop: st,
                  feedId,
                  cfg,
                  tripId: tid,
                  routeId: row.routeId || rawShort,
                  line: displayLine,
                  operator: liveV?.meta?.operator || cfg.operator,
                  vehicleType: liveV?.type ?? vType,
                  headsign: row.headsign || row.longName || '',
                  timeMs: rtMs,
                  scheduledMs: schedMs,
                  delaySec,
                  seq: row.seq,
                  isLive: Boolean(
                    liveV || (tuEntry && (delaySec !== undefined || validTuArr !== undefined)),
                  ),
                  vehicleId: liveV?.id,
                  shapeId: row.shapeId || undefined,
                };
                if (filterUrbanLongDistance && isLdRail) {
                  continue;
                }
                if (!applyLive || applyRailLiveHint(candidate)) {
                  hits.push(candidate);
                  added++;
                  if (!isLdRail && candidate.vehicleType === 'train') {
                    nonLongDistanceAdded++;
                  }
                }
              }
              return { added, nonLongDistanceAdded };
            };

            let allWindowOk = true;
            const winByDay: Array<{ daySpec: (typeof daySpecs)[number]; map: Map<string, SqliteWindowStopDeparture[]> }> = [];
            for (const daySpec of daySpecs) {
              const padBeforeSec = daySpec.isNextDay ? 0 : isLiveQueryWindow ? 45 * 60 : 5 * 60;
              const minSec = daySpec.isNextDay
                ? 0
                : Math.max(0, Math.floor((minMs - daySpec.midnightEpochMs) / 1000) - padBeforeSec);
              const maxSec = daySpec.isNextDay
                ? Math.min(86_399, Math.ceil((maxMs - daySpec.midnightEpochMs) / 1000) + 35 * 60)
                : Math.ceil((maxMs - daySpec.midnightEpochMs) / 1000) + 35 * 60;
              const winMap = this.sqliteStore.getWindowStopDepartures(feedId, stopSet, minSec, maxSec);
              if (!winMap) {
                allWindowOk = false;
                break;
              }
              winByDay.push({ daySpec, map: winMap });
            }
            if (allWindowOk) {
              usedWindowSqlite = true;
              for (const { daySpec, map } of winByDay) {
                const expiredSvcs = daySpec.expiredServices;
                for (const [sid, rows] of map) {
                  const st = stopMap.get(sid);
                  if (!st) continue;
                  const res = scanWindowRows(
                    st,
                    sid,
                    rows,
                    daySpec.midnightEpochMs,
                    daySpec.activeServices,
                    daySpec.isNextDay,
                  );
                  if (res.added === 0 && expiredSvcs && expiredSvcs.size > 0) {
                    scanWindowRows(
                      st,
                      sid,
                      rows,
                      daySpec.midnightEpochMs,
                      expiredSvcs,
                      daySpec.isNextDay,
                    );
                  } else if (
                    cfg.defaultType === 'train' &&
                    res.nonLongDistanceAdded === 0 &&
                    expiredSvcs &&
                    expiredSvcs.size > 0
                  ) {
                    scanWindowRows(
                      st,
                      sid,
                      rows,
                      daySpec.midnightEpochMs,
                      expiredSvcs,
                      daySpec.isNextDay,
                      true,
                    );
                  }
                }
              }
            }
          }

          if (!usedWindowSqlite) {
            schedByStop = await this.loadStaticStopTimesForStops(cfg, stopSet);

            const scanStopTrips = (
              st: MapStopPin & { distanceMeters: number },
              sid: string,
              byTrip: Map<string, StaticStopArrivalEntry>,
              midnightEpochMs: number,
              activeServices: Set<string> | null,
              isNextDay: boolean,
              nonLongDistanceOnly = false,
            ): { added: number; nonLongDistanceAdded: number } => {
              let added = 0;
              let nonLongDistanceAdded = 0;
              for (const [tid, entry] of byTrip) {
                if (isNextDay && entry.sec >= 86400) continue;
                if (/^NTV-\d{3,5}-\d{3,5}(?:-|$)/i.test(tid.trim())) continue;
                const tMeta = idx?.trips.get(tid);
                if (activeServices && (!tMeta?.serviceId || !activeServices.has(tMeta.serviceId))) {
                  continue;
                }
                const schedMs = midnightEpochMs + entry.sec * 1000;
                const applyLive =
                  isLiveQueryWindow && !isNextDay && schedMs <= effectiveDepMs + 8 * 3600_000;
                const tuEntry = applyLive ? tuFeed?.byTripId.get(tid) : undefined;
                if (tuEntry?.isCancelled) continue;
                const tuMatch = tuEntry?.stopUpdates.find((u) => u.stopId === sid);
                const rawDelaySec = tuMatch?.delaySec ?? tuEntry?.delaySec;
                const delaySec =
                  typeof rawDelaySec === 'number' && Math.abs(rawDelaySec) <= 4 * 3600
                    ? rawDelaySec
                    : undefined;
                const validTuArr =
                  tuMatch?.arrivalTimeMs !== undefined &&
                  Math.abs(tuMatch.arrivalTimeMs - schedMs) <= 4 * 3600_000
                    ? tuMatch.arrivalTimeMs
                    : undefined;
                const rtMs =
                  validTuArr ??
                  (typeof delaySec === 'number' ? schedMs + delaySec * 1000 : schedMs);
                if (rtMs < minMs && schedMs < minMs) continue;
                if (rtMs > maxMs + 30 * 60_000) continue;
                if (rtMs > maxMs && schedMs > maxMs) continue;

                const rMeta = tMeta?.routeId ? idx?.routes.get(tMeta.routeId) : undefined;
                const rawShort = rMeta?.shortName || tMeta?.routeId || '?';
                const classified = cfg.classify ? cfg.classify(rawShort, rMeta?.longName || '', rMeta?.routeType) : undefined;
                const line = classified?.cleanRoute || rawShort;
                const vType = classified?.type ?? st.vehicleType ?? cfg.defaultType;
                const liveV = applyLive ? vehiclesByTrip.get(tid) : undefined;
                const isTrainMode = vType === 'train' || liveV?.type === 'train' || cfg.defaultType === 'train';
                const rawTrainNum = isTrainMode
                  ? extractRailTrainNumberStructured({ tripId: tid })
                  : undefined;
                const displayLine =
                  rawTrainNum && /^(RV|FR|FA|FB|IC|ICN|EC|EN|SFM|REG|R)$/i.test(line.trim()) && !line.includes(rawTrainNum)
                    ? `${line.trim().toUpperCase()} ${rawTrainNum}`
                    : line;
                const k = `${sid}|${tid}|${schedMs}`;
                if (seenFeedTripStop.has(k)) continue;
                const isLdRail = isLongDistanceRailLine(feedId, displayLine, liveV?.type ?? vType);
                if (nonLongDistanceOnly && isLdRail) continue;
                seenFeedTripStop.add(k);
                seenFeedTripStop.add(`${sid}|${tid}`);

                const candidate: SchedStopHit = {
                  stop: st,
                  feedId,
                  cfg,
                  tripId: tid,
                  routeId: tMeta?.routeId || rawShort,
                  line: displayLine,
                  operator: liveV?.meta?.operator || cfg.operator,
                  vehicleType: liveV?.type ?? vType,
                  headsign: tMeta?.headsign || rMeta?.longName || '',
                  timeMs: rtMs,
                  scheduledMs: schedMs,
                  delaySec,
                  seq: entry.seq,
                  isLive: Boolean(liveV || (tuEntry && (delaySec !== undefined || validTuArr !== undefined))),
                  vehicleId: liveV?.id,
                  shapeId: tMeta?.shapeId,
                };
                if (filterUrbanLongDistance && isLdRail) {
                  continue;
                }
                if (!applyLive || applyRailLiveHint(candidate)) {
                  hits.push(candidate);
                  added++;
                  if (!isLdRail && candidate.vehicleType === 'train') {
                    nonLongDistanceAdded++;
                  }
                }
              }
              return { added, nonLongDistanceAdded };
            };

            for (const daySpec of daySpecs) {
              const expiredSvcs = daySpec.expiredServices;
              for (const [sid, byTrip] of schedByStop) {
                const st = stopMap.get(sid);
                if (!st) continue;
                const res = scanStopTrips(
                  st,
                  sid,
                  byTrip,
                  daySpec.midnightEpochMs,
                  daySpec.activeServices,
                  daySpec.isNextDay,
                );
                if (res.added === 0 && expiredSvcs && expiredSvcs.size > 0) {
                  scanStopTrips(
                    st,
                    sid,
                    byTrip,
                    daySpec.midnightEpochMs,
                    expiredSvcs,
                    daySpec.isNextDay,
                  );
                } else if (
                  cfg.defaultType === 'train' &&
                  res.nonLongDistanceAdded === 0 &&
                  expiredSvcs &&
                  expiredSvcs.size > 0
                ) {
                  scanStopTrips(
                    st,
                    sid,
                    byTrip,
                    daySpec.midnightEpochMs,
                    expiredSvcs,
                    daySpec.isNextDay,
                    true,
                  );
                }
              }
            }
          }
        }

        // Pure RT TripUpdates fallback (when stop_times weren't present or in unit tests) — ONLY inside live query window
        if (isLiveQueryWindow && tuFeed) {
          for (const st of stopList) {
            const tuMatches = tuFeed.byStopId.get(st.stopId) ?? [];
            for (const { entry, stopIdx } of tuMatches) {
              if (!entry.tripId || entry.isCancelled) continue;
              const stu = entry.stopUpdates[stopIdx];
              if (stu.isSkipped || !stu.arrivalTimeMs) continue;
              const rawDelaySec = stu.delaySec ?? entry.delaySec;
              if (typeof rawDelaySec === 'number' && Math.abs(rawDelaySec) > 4 * 3600) continue;
              const delaySec = rawDelaySec;
              const scheduledMs =
                typeof delaySec === 'number'
                  ? stu.arrivalTimeMs - delaySec * 1000
                  : stu.arrivalTimeMs;
              if (stu.arrivalTimeMs < minMs && scheduledMs < minMs) continue;
              if (stu.arrivalTimeMs > maxMs && scheduledMs > maxMs) continue;
              const k = `${st.stopId}|${entry.tripId}`;
              if (seenFeedTripStop.has(k)) continue;
              seenFeedTripStop.add(k);

              const tMeta = idx?.trips.get(entry.tripId);
              if (activeTodaySet && tMeta?.serviceId && !activeTodaySet.has(tMeta.serviceId)) {
                continue;
              }
              if (
                staticSeenTripAtStop.has(`${st.stopId}|${entry.tripId}`) ||
                schedByStop?.get(st.stopId)?.has(entry.tripId)
              ) {
                continue;
              }
              const rId = entry.routeId || tMeta?.routeId || '';
              const rMeta = rId ? idx?.routes.get(rId) : undefined;
              const rawShort = rMeta?.shortName || rId || '?';
              const classified = cfg.classify ? cfg.classify(rawShort, rMeta?.longName || '', rMeta?.routeType) : undefined;
              const line = classified?.cleanRoute || rawShort;
              const liveV = vehiclesByTrip.get(entry.tripId);
              const vType = liveV?.type ?? classified?.type ?? st.vehicleType ?? cfg.defaultType;
              const isTrainMode = vType === 'train' || cfg.defaultType === 'train';
              const rawTrainNum = isTrainMode
                ? extractRailTrainNumberStructured({ tripId: entry.tripId })
                : undefined;
              const displayLine =
                rawTrainNum && /^(RV|FR|FA|FB|IC|ICN|EC|EN|SFM|REG|R)$/i.test(line.trim()) && !line.includes(rawTrainNum)
                  ? `${line.trim().toUpperCase()} ${rawTrainNum}`
                  : line;

              const candidate: SchedStopHit = {
                stop: st,
                feedId,
                cfg,
                tripId: entry.tripId,
                routeId: rId || rawShort,
                line: displayLine,
                operator: liveV?.meta?.operator || cfg.operator,
                vehicleType: vType,
                headsign: tMeta?.headsign || rMeta?.longName || '',
                timeMs: stu.arrivalTimeMs,
                scheduledMs,
                delaySec,
                seq: stu.sequence ?? stopIdx + 1,
                isLive: true,
                vehicleId: liveV?.id,
                shapeId: tMeta?.shapeId,
              };
              if (applyRailLiveHint(candidate)) hits.push(candidate);
            }
          }
        }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[RouteService] collectWindowHits failed (${feedId}): ${msg}`);
        }
      });

      await Promise.all(feedTasks);
      return hits;
    };

    const destAheadMs =
      straightDistM >= 100_000
        ? 14 * 3600_000
        : (isLongTrip ? 240 + 180 : 150 + 180) * 60_000;
    const minTransitSec =
      straightDistM >= 35_000 ? Math.floor(straightDistM / (260 / 3.6)) : 0;
    const destMinMs =
      arriveByMs !== undefined
        ? effectiveDepMs - 3 * 60_000
        : effectiveDepMs + Math.max(60_000, minTransitSec * 1000);
    let [originHits, destHits] = await Promise.all([
      collectWindowHits(nearOrigin, effectiveDepMs - 3 * 60_000, windowEndMs),
      collectWindowHits(nearDest, destMinMs, effectiveDepMs + destAheadMs),
    ]);

    // Overnight/late-evening fallback: if few/no departures exist inside the initial window (e.g. 23:00),
    // automatically expand into next-morning services (~10h ahead) so first trains of tomorrow appear.
    if (arriveByMs === undefined && originHits.length < 4) {
      windowEndMs = effectiveDepMs + 10 * 3600_000;
      [originHits, destHits] = await Promise.all([
        collectWindowHits(nearOrigin, effectiveDepMs - 3 * 60_000, windowEndMs),
        collectWindowHits(nearDest, destMinMs, effectiveDepMs + Math.max(destAheadMs, 12 * 3600_000)),
      ]);
    }

    if (originHits.length === 0 || destHits.length === 0) return [];

    // Resolve live delay & expected timestamp for an intermediate stop along a trip
    const resolveStopLiveTiming = (
      feedId: string,
      tripId: string,
      stopId: string,
      schedMs: number,
      fallbackDelaySec?: number,
    ): { liveMs: number; delaySec?: number; isLive: boolean } => {
      if (!isLiveQueryWindow || schedMs > effectiveDepMs + 10 * 3600_000) {
        return { liveMs: schedMs, delaySec: undefined, isLive: false };
      }
      const tuFeed = this.tripUpdatesCache.get(feedId);
      const tuEntry = tuFeed?.byTripId.get(tripId);
      const stu = tuEntry?.stopUpdates.find((u) => u.stopId === stopId);
      const rawDelaySec = stu?.delaySec ?? tuEntry?.delaySec ?? fallbackDelaySec;
      const delaySec =
        typeof rawDelaySec === 'number' && Math.abs(rawDelaySec) <= 4 * 3600
          ? rawDelaySec
          : undefined;
      const validStuArr =
        stu?.arrivalTimeMs !== undefined &&
        Math.abs(stu.arrivalTimeMs - schedMs) <= 4 * 3600_000
          ? stu.arrivalTimeMs
          : undefined;
      const liveMs =
        validStuArr ??
        (typeof delaySec === 'number' ? schedMs + delaySec * 1000 : schedMs);
      return {
        liveMs,
        delaySec,
        isLive: Boolean((tuEntry || stu) && (delaySec !== undefined || validStuArr !== undefined)),
      };
    };

    // Helper: fetch exact stop sequence & shape for a transit leg
    const buildTransitLeg = async (
      board: SchedStopHit,
      alightLat: number,
      alightLon: number,
      alightName: string,
      alightStopId: string,
      alightTimeMs: number,
      alightScheduledMs?: number,
      alightDelaySec?: number,
      boardLiveNote?: string,
      allowNetworkSnap = true,
    ): Promise<TripLeg> => {
      const idx = getIndexForFeed(board.feedId, board.cfg);
      const batchMap = await this.loadBatchTripStopTimes(board.cfg, new Set([board.tripId]));
      const stopRows = batchMap.get(board.tripId) ?? [];

      const intermediateStops: Array<{ stopId?: string; name: string; lat: number; lon: number; timeMs?: number }> = [];
      const fullTripStops: Array<{
        stopId?: string;
        name: string;
        lat: number;
        lon: number;
        timeMs?: number;
        role: 'before' | 'board' | 'ride' | 'alight' | 'after';
      }> = [];
      let boardRowIdx = -1;
      let alightRowIdx = -1;
      for (let i = 0; i < stopRows.length; i++) {
        if (stopRows[i].stopId === board.stop.stopId && boardRowIdx < 0) boardRowIdx = i;
        if (stopRows[i].stopId === alightStopId) alightRowIdx = i;
      }
      if (boardRowIdx >= 0 && alightRowIdx > boardRowIdx && idx) {
        const boardArrSec = stopRows[boardRowIdx].arrivalSec;
        for (let i = 0; i < stopRows.length; i++) {
          const row = stopRows[i];
          const sm = getStopFast(board.feedId, row.stopId, idx);
          if (!sm) continue;
          const timeMs =
            typeof boardArrSec === 'number' &&
            Number.isFinite(boardArrSec) &&
            typeof row.arrivalSec === 'number' &&
            Number.isFinite(row.arrivalSec)
              ? Math.round(board.timeMs + (row.arrivalSec - boardArrSec) * 1000)
              : undefined;
          const role: 'before' | 'board' | 'ride' | 'alight' | 'after' =
            i < boardRowIdx
              ? 'before'
              : i === boardRowIdx
                ? 'board'
                : i < alightRowIdx
                  ? 'ride'
                  : i === alightRowIdx
                    ? 'alight'
                    : 'after';
          fullTripStops.push({
            stopId: row.stopId,
            name: sm.name,
            lat: sm.lat,
            lon: sm.lon,
            timeMs,
            role,
          });
          if (i >= boardRowIdx && i <= alightRowIdx) {
            intermediateStops.push({
              stopId: row.stopId,
              name: sm.name,
              lat: sm.lat,
              lon: sm.lon,
              timeMs,
            });
          }
        }
      }

      let shape: Array<[number, number]> = [];
      if (board.shapeId && idx) {
        const flat = idx.shapes.get(board.shapeId);
        if (flat && flat.length >= 4) {
          const fullShape: Array<[number, number]> = [];
          for (let i = 0; i < flat.length; i += 2) {
            fullShape.push([flat[i], flat[i + 1]]);
          }
          shape = sliceShapeBetweenCoords(
            fullShape,
            board.stop.lat,
            board.stop.lon,
            alightLat,
            alightLon,
          );
        }
      }
      if (
        shape.length < 2 &&
        this.allowNetworkGeometry &&
        (board.vehicleType === 'train' ||
          board.vehicleType === 'tram' ||
          board.vehicleType === 'bus')
      ) {
        const isRail = board.vehicleType === 'train';
        const waypoints =
          intermediateStops.length >= 2
            ? intermediateStops.map((s) => ({ lat: s.lat, lon: s.lon }))
            : [
                { lat: board.stop.lat, lon: board.stop.lon },
                { lat: alightLat, lon: alightLon },
              ];
        const snapKey = `plan:${board.feedId}:${board.vehicleType}:${board.line}:${board.stop.stopId}:${alightLat.toFixed(4)},${alightLon.toFixed(4)}`;
        const cachedShape = this.routeGeometry.getCachedShape?.(snapKey);
        if (cachedShape && cachedShape.length >= 2) {
          shape = cachedShape;
        } else if (allowNetworkSnap) {
          const snapTimeoutMs = 250;
          const snapPromise = this.routeGeometry
            .snapStopsToNetwork(snapKey, board.vehicleType, waypoints, {
              allowSegmentedFallback: isRail,
              maxWaypoints: isRail ? 10 : 12,
              timeoutMs: isRail ? 950 : 650,
            })
            .catch(() => [] as Array<[number, number]>);
          const snapped = await Promise.race([
            snapPromise,
            new Promise<Array<[number, number]>>((resolve) =>
              setTimeout(() => resolve([]), snapTimeoutMs),
            ),
          ]);
          if (snapped.length >= 2) {
            shape = snapped;
          }
        } else {
          // Non-blocking warm-up so subsequent views get snapped geometry in 0ms (S1)
          void this.routeGeometry
            .snapStopsToNetwork(snapKey, board.vehicleType, waypoints, {
              allowSegmentedFallback: false,
              maxWaypoints: 10,
              timeoutMs: 900,
            })
            .catch(() => undefined);
        }
      }
      if (shape.length < 2 && intermediateStops.length >= 2) {
        shape = intermediateStops.map((s) => [s.lat, s.lon] as [number, number]);
      }
      if (shape.length < 2) {
        shape = [
          [board.stop.lat, board.stop.lon],
          [alightLat, alightLon],
        ];
      }

      let distM = 0;
      for (let i = 1; i < shape.length; i++) {
        distM += haversineDistanceMeters(shape[i - 1][0], shape[i - 1][1], shape[i][0], shape[i][1]);
      }
      if (distM < 1) distM = haversineDistanceMeters(board.stop.lat, board.stop.lon, alightLat, alightLon);

      const boardDelta = board.delaySec;
      const alightDelta = alightDelaySec ?? board.delaySec;
      const liveTimingStatus = classifyLiveTimingStatus(boardDelta);
      let liveNote = boardLiveNote;
      if (!liveNote && typeof boardDelta === 'number') {
        const mins = Math.round(boardDelta / 60);
        if (mins >= 1) liveNote = `Ritardo live +${mins} min`;
        else if (mins <= -1) liveNote = `In anticipo ${mins} min`;
      }

      return {
        mode: 'transit',
        vehicleType: board.vehicleType,
        fromName: board.stop.stopName,
        toName: alightName,
        fromLat: board.stop.lat,
        fromLon: board.stop.lon,
        toLat: alightLat,
        toLon: alightLon,
        distanceMeters: Math.round(distM),
        durationSec: Math.max(60, Math.round((alightTimeMs - board.timeMs) / 1000)),
        departureMs: board.timeMs,
        arrivalMs: alightTimeMs,
        scheduledDepartureMs: board.scheduledMs,
        scheduledArrivalMs: alightScheduledMs ?? alightTimeMs,
        boardingDeltaSec: boardDelta,
        alightingDeltaSec: alightDelta,
        liveTimingStatus,
        liveNote,
        line: board.line,
        operator: board.operator,
        source: board.feedId,
        headsign: board.headsign || undefined,
        stopCount: intermediateStops.length >= 2 ? intermediateStops.length - 1 : undefined,
        intermediateStops: intermediateStops.length >= 2 ? intermediateStops : undefined,
        fullTripStops: fullTripStops.length >= 2 ? fullTripStops : undefined,
        delaySec: boardDelta,
        isLive: board.isLive,
        vehicleId: board.vehicleId,
        tripId: board.tripId,
        canInspectLive: Boolean(
          board.vehicleId || (board.isLive && board.feedId && board.tripId),
        ),
        platformLabel: board.platformLabel,
        scheduledPlatform: board.scheduledPlatform,
        confirmedPlatform: board.confirmedPlatform,
        isPlatformConfirmed: board.isPlatformConfirmed,
        shape,
      };
    };

    const makeWalkLeg = (
      fromLat: number,
      fromLon: number,
      fromName: string,
      toLat: number,
      toLon: number,
      toName: string,
      access?: PlatformAccessEstimate,
    ): TripLeg | null => {
      const walk = estimateWalkMetrics(fromLat, fromLon, toLat, toLon);
      const extraSec = access?.extraDurationSec ?? 0;
      const extraDistM = access?.extraDistanceM ?? 0;
      const totalDurationSec = walk.durationSec + extraSec;
      const totalDistanceMeters = walk.distanceMeters + extraDistM;
      if (walk.distanceMeters <= 0 && extraSec < 45) return null;
      if (totalDurationSec <= 0) return null;
      return {
        mode: 'walk',
        fromName,
        toName,
        fromLat,
        fromLon,
        toLat,
        toLon,
        distanceMeters: Math.max(totalDistanceMeters, extraSec >= 45 ? 40 : 0),
        durationSec: totalDurationSec,
        liveNote: extraSec >= 45 ? access?.note : undefined,
        shape: [
          [fromLat, fromLon],
          [toLat, toLon],
        ],
      };
    };

    const destByTrip = new Map<string, SchedStopHit[]>();
    for (const d of destHits) {
      const k = `${d.feedId}|${d.tripId}`;
      let list = destByTrip.get(k);
      if (!list) {
        list = [];
        destByTrip.set(k, list);
      }
      list.push(d);
    }

    interface CandidatePlan {
      key: string;
      totalArrMs: number;
      walkSecTotal?: number;
      transfers: number;
      isDirect: boolean;
      oHit: SchedStopHit;
      dHit: SchedStopHit;
      boardingNote?: string;
      coincidenceSummary?: CoincidenceSummary;
      walkStartAcc?: PlatformAccessEstimate;
      walkEndAcc?: PlatformAccessEstimate;
      midBridge?: {
        firstAlightLat: number;
        firstAlightLon: number;
        firstAlightName: string;
        firstAlightStopId: string;
        firstAlightMs: number;
        firstAlightScheduledMs: number;
        firstAlightDelaySec?: number;
        secondBoardHit: SchedStopHit;
        transferAcc?: PlatformAccessEstimate;
        thirdRailBridge?: {
          railBoardHit: SchedStopHit;
          railAlightLat: number;
          railAlightLon: number;
          railAlightName: string;
          railAlightStopId: string;
          railAlightMs: number;
          railAlightScheduledMs: number;
          railAlightDelaySec?: number;
          railEntryAcc?: PlatformAccessEstimate;
          railExitAcc?: PlatformAccessEstimate;
        };
      };
    }

    // Track lines where the very next scheduled departure was missed ONLY because the vehicle ran early
    const missedEarlyByLine = new Map<string, number>();

    // 1. Direct rides (checking both live catchability AND early departures that already slipped away)
    const directCandidates: CandidatePlan[] = [];
    for (const o of originHits) {
      const walkStart = estimateWalkMetrics(from.lat, from.lon, o.stop.lat, o.stop.lon);
      const walkStartAcc = estimateStationEndpointAccess({
        index: getIndexForFeed(o.feedId, o.cfg),
        stopId: o.stop.stopId,
        stopName: o.stop.stopName,
        vehicleType: o.vehicleType,
        externalLat: from.lat,
        externalLon: from.lon,
        direction: 'entry',
        platformLabel: o.platformLabel,
      });
      const walkStartSec = walkStart.durationSec + walkStartAcc.extraDurationSec;
      const minCatchMs = effectiveDepMs + walkStartSec * 1000;
      const slackBoardMs =
        effectiveDepMs + Math.max(0, walkStartSec - (walkStartSec >= 90 ? 15 : 0)) * 1000;

      if (o.timeMs < slackBoardMs) {
        if (o.scheduledMs >= minCatchMs - 30_000 && (o.delaySec ?? 0) <= -45) {
          const lineK = `dir|${o.feedId}|${o.line}`;
          const prev = missedEarlyByLine.get(lineK);
          if (!prev || o.scheduledMs < prev) missedEarlyByLine.set(lineK, o.scheduledMs);
        }
        continue;
      }

      const dList = destByTrip.get(`${o.feedId}|${o.tripId}`);
      if (!dList) continue;
      for (const d of dList) {
        const schedRideMs = Math.max(45_000, d.scheduledMs - o.scheduledMs);
        if (d.timeMs <= o.timeMs + Math.max(45_000, schedRideMs * 0.45)) continue;
        if (o.seq !== undefined && d.seq !== undefined && d.seq <= o.seq) continue;
        const walkEnd = estimateWalkMetrics(d.stop.lat, d.stop.lon, to.lat, to.lon);
        const walkEndAcc = estimateStationEndpointAccess({
          index: getIndexForFeed(d.feedId, d.cfg),
          stopId: d.stop.stopId,
          stopName: d.stop.stopName,
          vehicleType: d.vehicleType,
          externalLat: to.lat,
          externalLon: to.lon,
          direction: 'exit',
        });
        const walkEndSec = walkEnd.durationSec + walkEndAcc.extraDurationSec;
        if (arriveByMs !== undefined && d.timeMs + walkEndSec * 1000 > arriveByMs + 60_000) {
          continue;
        }
        const totalArrMs = d.timeMs + walkEndSec * 1000;

        let boardingNote: string | undefined;
        let coincidenceSummary: CoincidenceSummary | undefined;
        if (o.scheduledMs < minCatchMs && o.timeMs >= slackBoardMs && (o.delaySec ?? 0) >= 60) {
          const dMin = Math.round((o.delaySec ?? 0) / 60);
          boardingNote = `In ritardo +${dMin} min → riesci a prenderlo!`;
          coincidenceSummary = {
            status: 'rescued',
            headline: `${o.line} in ritardo (+${dMin}m) → lo prendi in tempo alle ${formatRomeClock(o.timeMs)}`,
            transfers: [],
          };
        } else if ((o.delaySec ?? 0) <= -45) {
          const eMin = Math.abs(Math.round((o.delaySec ?? 0) / 60));
          const slackSec = Math.round((o.timeMs - minCatchMs) / 1000);
          boardingNote =
            slackSec <= 120
              ? `In anticipo -${eMin} min · affrettati!`
              : `In anticipo -${eMin} min · arrivo anticipato`;
        }

        directCandidates.push({
          key: `dir|${o.feedId}|${o.line}`,
          totalArrMs,
          walkSecTotal: walkStartSec + walkEndSec,
          transfers: 0,
          isDirect: true,
          oHit: o,
          dHit: d,
          boardingNote,
          coincidenceSummary,
          walkStartAcc,
          walkEndAcc,
        });
      }
    }

    if (arriveByMs !== undefined) {
      directCandidates.sort((a, b) => b.oHit.timeMs - a.oHit.timeMs || a.totalArrMs - b.totalArrMs);
    } else {
      directCandidates.sort((a, b) => {
        const aPen = (a.walkSecTotal ?? 0) > 1080 ? ((a.walkSecTotal ?? 0) - 1080) * 3_500 : 0;
        const bPen = (b.walkSecTotal ?? 0) > 1080 ? ((b.walkSecTotal ?? 0) - 1080) * 3_500 : 0;
        return a.totalArrMs + aPen - (b.totalArrMs + bPen);
      });
    }

    const bestDirectByLine = new Map<string, CandidatePlan>();
    const extraDirectByTrip: CandidatePlan[] = [];
    const seenDirectTripKeys = new Set<string>();
    const keptDepTimesByLine = new Map<string, number[]>();
    for (const cand of directCandidates) {
      const physicalTripKey = `${cand.oHit.feedId}|${cand.oHit.tripId}`;
      if (seenDirectTripKeys.has(physicalTripKey)) continue;
      seenDirectTripKeys.add(physicalTripKey);

      const minSpacingMs = cand.oHit.vehicleType === 'train' ? 5 * 60_000 : 15 * 60_000;
      const maxPerLine = cand.oHit.vehicleType === 'train' ? 4 : 3;
      if (!bestDirectByLine.has(cand.key)) {
        const earlierMissedMs = missedEarlyByLine.get(cand.key);
        if (earlierMissedMs && !cand.coincidenceSummary) {
          cand.coincidenceSummary = {
            status: 'missed',
            headline: `${cand.oHit.line} delle ${formatRomeClock(earlierMissedMs)} partito in anticipo → presa corsa delle ${formatRomeClock(cand.oHit.timeMs)}`,
            transfers: [],
          };
        }
        bestDirectByLine.set(cand.key, cand);
        keptDepTimesByLine.set(cand.key, [cand.oHit.timeMs]);
      } else if (extraDirectByTrip.length < 24) {
        const prevDeps = keptDepTimesByLine.get(cand.key) ?? [];
        const tooClose = prevDeps.some((t) => Math.abs(cand.oHit.timeMs - t) < minSpacingMs);
        if (!tooClose && prevDeps.length < maxPerLine) {
          prevDeps.push(cand.oHit.timeMs);
          keptDepTimesByLine.set(cand.key, prevDeps);
          extraDirectByTrip.push({
            ...cand,
            key: `${cand.key}|${cand.oHit.tripId}`,
          });
        }
      }
      if (bestDirectByLine.size >= 18 && extraDirectByTrip.length >= 24) break;
    }

    // Helper: pick mode-balanced hits so duplicate calendar variants & high-frequency bus lines
    // never crowd out trains, metro, or less frequent tram/bus corridors.
    const pickBalancedHits = (pool: SchedStopHit[], isOut: boolean): SchedStopHit[] => {
      const filtered = isOut
        ? pool.filter((o) => {
            const wStartSec = estimateWalkMetrics(from.lat, from.lon, o.stop.lat, o.stop.lon).durationSec;
            const slack = effectiveDepMs + Math.max(0, wStartSec - (wStartSec >= 90 ? 15 : 0)) * 1000;
            return o.timeMs >= slack;
          })
        : pool;

      // 1) When a trip serves multiple stops inside the search circle, keep the closest stop to endpoint.
      const closestStopPerTrip = new Map<string, SchedStopHit>();
      for (const h of filtered) {
        const tk = `${h.feedId}|${h.tripId}`;
        const prev = closestStopPerTrip.get(tk);
        if (!prev || h.stop.distanceMeters < prev.stop.distanceMeters) {
          closestStopPerTrip.set(tk, h);
        }
      }

      // 2) Collapse exact same physical scheduled departures (duplicate GTT/GTFS calendar sub-variants at same minute).
      const dedupByMinute = new Map<string, SchedStopHit>();
      for (const h of closestStopPerTrip.values()) {
        const minSlot = Math.round(h.scheduledMs / 60_000);
        const mk = `${h.feedId}|${h.vehicleType}|${h.line.trim().toUpperCase()}|${normalizeStopName(h.headsign)}|${minSlot}`;
        const prev = dedupByMinute.get(mk);
        if (
          !prev ||
          (h.isLive && !prev.isLive) ||
          (h.isLive === prev.isLive && h.stop.distanceMeters < prev.stop.distanceMeters)
        ) {
          dedupByMinute.set(mk, h);
        }
      }

      const sorted = Array.from(dedupByMinute.values()).sort((a, b) =>
        arriveByMs !== undefined && !isOut ? b.timeMs - a.timeMs : a.timeMs - b.timeMs,
      );

      const isLongDistanceRail = (h: SchedStopHit) => {
        if (h.vehicleType !== 'train') return false;
        const l = h.line.trim().toUpperCase();
        return (
          /^(FR|FA|FB|IC|ICN|EC|EN|ITALO|FRECCIAROSSA|FRECCIARGENTO|FRECCIABIANCA|INTERCITY)/i.test(l) ||
          /^(FR|FA|FB|IC|ICN|EC|EN|ITALO)/i.test(l.split(/\s+/)[0]) ||
          (isIntercity && /^RV/i.test(l))
        );
      };

      const longDistanceByFeed = new Map<string, SchedStopHit[]>();
      const regionalByFeed = new Map<string, SchedStopHit[]>();
      const coachHits: SchedStopHit[] = [];
      const metroHits: SchedStopHit[] = [];
      const tramByCorridor = new Map<string, SchedStopHit[]>();
      const busByCorridor = new Map<string, SchedStopHit[]>();
      const windowBucketCount = new Map<string, number>();

      const longDistanceCap = isIntercity ? 450 : 200;
      const regionalCap = isIntercity ? 350 : 180;
      const coachCap = isIntercity ? 80 : 32;
      const metroCap = isLongTrip ? 100 : 60;
      const tramCap = isLongTrip ? 64 : 44;
      const busCap = isLongTrip ? 96 : 64;

      const pushToFeedBucket = (
        map: Map<string, SchedStopHit[]>,
        feedId: string,
        hit: SchedStopHit,
        maxPerFeed: number,
      ) => {
        let bucket = map.get(feedId);
        if (!bucket) {
          bucket = [];
          map.set(feedId, bucket);
        }
        if (bucket.length < maxPerFeed) bucket.push(hit);
      };

      const roundRobinBuckets = (map: Map<string, SchedStopHit[]>, cap: number): SchedStopHit[] => {
        const buckets = Array.from(map.values());
        const out: SchedStopHit[] = [];
        let cursor = 0;
        while (out.length < cap) {
          let pushed = false;
          for (const bucket of buckets) {
            if (cursor < bucket.length) {
              out.push(bucket[cursor]);
              pushed = true;
              if (out.length >= cap) break;
            }
          }
          if (!pushed) break;
          cursor++;
        }
        return out;
      };

      for (const h of sorted) {
        if (h.vehicleType === 'train') {
          const isLd = isLongDistanceRail(h);
          const winBucket = Math.floor(h.timeMs / (isLd ? 15 * 60_000 : 25 * 60_000));
          // Key rail bucket by routeId too so local coastal REG trains never crowd out longer-distance RV/IC trains
          const rk = `${h.feedId}|${h.routeId}|${normalizeStopName(h.headsign)}|${winBucket}`;
          const cnt = windowBucketCount.get(rk) ?? 0;
          if (cnt >= (isLd ? 4 : 3)) continue;
          windowBucketCount.set(rk, cnt + 1);
          if (isLd) {
            pushToFeedBucket(longDistanceByFeed, h.feedId, h, longDistanceCap);
          } else {
            pushToFeedBucket(regionalByFeed, h.feedId, h, regionalCap);
          }
        } else if (isIntercityCoachFeed(h.feedId, h.cfg)) {
          if (coachHits.length < coachCap) coachHits.push(h);
        } else if (h.vehicleType === 'metro') {
          const winBucket = Math.floor(h.timeMs / (isLongTrip ? 15 * 60_000 : 10 * 60_000));
          const mk = `${h.feedId}|${h.line}|${h.headsign}|${winBucket}`;
          const cnt = windowBucketCount.get(mk) ?? 0;
          if (cnt >= 2) continue;
          windowBucketCount.set(mk, cnt + 1);
          if (metroHits.length < metroCap) metroHits.push(h);
        } else {
          // Time-bucket surface corridors across the full window so frequent lines (e.g. Tram 4, Bus 68/55)
          // don't exhaust their quota in the first 30 min and starve later trains/coaches.
          const sWinBucket = Math.floor(h.timeMs / (isLongTrip ? 15 * 60_000 : 10 * 60_000));
          const sk = `${h.feedId}|${h.vehicleType}|${h.line}|${normalizeStopName(h.headsign)}|${sWinBucket}`;
          const sCnt = windowBucketCount.get(sk) ?? 0;
          if (sCnt >= (isLongTrip ? 1 : 2)) continue;
          windowBucketCount.set(sk, sCnt + 1);

          const corrKey = `${h.feedId}|${h.line}|${normalizeStopName(h.headsign)}`;
          const targetMap = h.vehicleType === 'tram' ? tramByCorridor : busByCorridor;
          let list = targetMap.get(corrKey);
          if (!list) {
            list = [];
            targetMap.set(corrKey, list);
          }
          if (list.length < (isOut ? 10 : 8)) {
            list.push(h);
          }
        }
      }

      const longDistanceRailHits = roundRobinBuckets(longDistanceByFeed, longDistanceCap);
      const regionalRailHits = roundRobinBuckets(regionalByFeed, regionalCap);

      // Round-robin separately across tram and bus corridors so every tram/bus line gets fair coverage across the window
      const tramHits = roundRobinBuckets(tramByCorridor, tramCap);
      const busHits = roundRobinBuckets(busByCorridor, busCap);

      const railHits = [...longDistanceRailHits, ...regionalRailHits];
      return [...railHits, ...coachHits, ...metroHits, ...tramHits, ...busHits];
    };

    // 2. 1-Transfer & Urban<->Rail Synchronization
    const transferPlans: CandidatePlan[] = [];
    const hasRailCandidate =
      nearOrigin.some((s) => s.vehicleType === 'train' || isIntercityCoachFeed(s.feedId, this.feedsById.get(s.feedId))) ||
      nearDest.some((s) => s.vehicleType === 'train' || isIntercityCoachFeed(s.feedId, this.feedsById.get(s.feedId)));
    const bestDirectWalkSec = Array.from(bestDirectByLine.values()).reduce(
      (minW, c) => Math.min(minW, c.walkSecTotal ?? 9999),
      9999,
    );
    if (bestDirectByLine.size < 8 || bestDirectWalkSec > 420 || isLongTrip || hasRailCandidate) {
      const pickedOut = pickBalancedHits(originHits, true);
      const pickedIn = pickBalancedHits(destHits, false);

      // Preload batch stop_times grouped by feed
      const byFeedTrips = new Map<TransitFeedConfig, Set<string>>();
      for (const h of [...pickedOut, ...pickedIn]) {
        let set = byFeedTrips.get(h.cfg);
        if (!set) {
          set = new Set<string>();
          byFeedTrips.set(h.cfg, set);
        }
        set.add(h.tripId);
      }
      await Promise.all(
        Array.from(byFeedTrips.entries()).map(([cfg, tids]) =>
          this.loadBatchTripStopTimes(cfg, tids),
        ),
      );

      // Batch-prefetch stop metadata for all stops referenced by loaded trip stop_times
      if (this.sqliteStore.enabled) {
        for (const [cfg, tids] of byFeedTrips) {
          if (!this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) continue;
          const existingMap = prefetchedStopsByFeed.get(cfg.id) ?? new Map<string, GtfsStopMeta>();
          const neededStopIds = new Set<string>();
          for (const tid of tids) {
            const rows = this.tripStopTimesCache.get(`${cfg.id}:${tid}`);
            if (!rows) continue;
            for (const r of rows) {
              if (!existingMap.has(r.stopId)) neededStopIds.add(r.stopId);
            }
          }
          if (neededStopIds.size > 0) {
            const fetched = this.sqliteStore.getStopsByIds(cfg.id, Array.from(neededStopIds));
            if (fetched) {
              for (const [sid, meta] of fetched) existingMap.set(sid, meta);
              prefetchedStopsByFeed.set(cfg.id, existingMap);
            }
          }
        }
      }

      interface OutReachNode {
        oHit: SchedStopHit;
        stopId: string;
        name: string;
        lat: number;
        lon: number;
        arrMs: number;
        schedArrMs: number;
        delaySec?: number;
      }
      const gridBuckets = new Map<string, OutReachNode[]>();
      const outByStopId = new Map<string, OutReachNode[]>();
      const seenTripInCell = new Set<string>();
      const cellModeCounts = new Map<string, { railMetro: number; tram: number; bus: number }>();
      const cellCorridorCount = new Map<string, number>();

      for (const oHit of pickedOut) {
        const idx = getIndexForFeed(oHit.feedId, oHit.cfg);
        const rows = this.tripStopTimesCache.get(`${oHit.feedId}:${oHit.tripId}`);
        if (!idx || !rows || rows.length < 2) continue;
        let boardIdx =
          oHit.seq !== undefined
            ? rows.findIndex((r) => r.stopId === oHit.stop.stopId && r.sequence === oHit.seq)
            : -1;
        if (boardIdx < 0) boardIdx = rows.findIndex((r) => r.stopId === oHit.stop.stopId);
        if (boardIdx < 0) continue;
        const boardSec = rows[boardIdx].arrivalSec;

        for (let i = boardIdx + 1; i < rows.length; i++) {
          const row = rows[i];
          const sm = getStopFast(oHit.feedId, row.stopId, idx);
          if (!sm) continue;
          if (boardSec !== undefined && row.arrivalSec !== undefined && row.arrivalSec < boardSec) {
            continue;
          }
          const deltaSec =
            boardSec !== undefined && row.arrivalSec !== undefined
              ? Math.max(60, row.arrivalSec - boardSec)
              : (i - boardIdx) * 90;
          const schedArrMs = oHit.scheduledMs + deltaSec * 1000;
          const rtAlight = resolveStopLiveTiming(
            oHit.feedId,
            oHit.tripId,
            row.stopId,
            schedArrMs,
            oHit.delaySec,
          );
          if (rtAlight.liveMs <= oHit.timeMs + Math.max(30_000, deltaSec * 450)) continue;
          const node: OutReachNode = {
            oHit,
            stopId: row.stopId,
            name: sm.name,
            lat: sm.lat,
            lon: sm.lon,
            arrMs: rtAlight.liveMs,
            schedArrMs,
            delaySec: rtAlight.delaySec,
          };
          const cell = `${Math.round(sm.lat * 140)}:${Math.round(sm.lon * 140)}`;
          const tripCellKey = `${cell}|${oHit.feedId}|${oHit.tripId}`;
          if (!seenTripInCell.has(tripCellKey)) {
            seenTripInCell.add(tripCellKey);
            let list = gridBuckets.get(cell);
            if (!list) {
              list = [];
              gridBuckets.set(cell, list);
            }
            let counts = cellModeCounts.get(cell);
            if (!counts) {
              counts = { railMetro: 0, tram: 0, bus: 0 };
              cellModeCounts.set(cell, counts);
            }
            const corrCellKey = `${cell}|${oHit.feedId}|${oHit.line}|${normalizeStopName(oHit.headsign)}`;
            const corrCnt = cellCorridorCount.get(corrCellKey) ?? 0;
            // Per-mode caps so train/metro never crowd out tram/bus feeders at major hubs
            if (oHit.vehicleType === 'metro' || oHit.vehicleType === 'train') {
              if (counts.railMetro < 60) {
                counts.railMetro++;
                list.push(node);
              }
            } else if (oHit.vehicleType === 'tram') {
              if (counts.tram < 24 && corrCnt < 3) {
                counts.tram++;
                cellCorridorCount.set(corrCellKey, corrCnt + 1);
                list.push(node);
              }
            } else {
              if (counts.bus < 28 && corrCnt < 2) {
                counts.bus++;
                cellCorridorCount.set(corrCellKey, corrCnt + 1);
                list.push(node);
              }
            }
          }

          let bySid = outByStopId.get(row.stopId);
          if (!bySid) {
            bySid = [];
            outByStopId.set(row.stopId, bySid);
          }
          bySid.push(node);
        }
      }

      const bestTransferByCombo = new Map<string, CandidatePlan>();
      const missedTransfersByCombo = new Map<
        string,
        { missedBoardMs: number; scheduledMarginSec: number; liveMarginSec: number; stopName: string; reason: string }
      >();

      const transferLoopStartMs = Date.now();
      for (const dHit of pickedIn) {
        if (Date.now() - transferLoopStartMs > 2_800 && bestTransferByCombo.size >= 6) break;
        const idx = getIndexForFeed(dHit.feedId, dHit.cfg);
        const rows = this.tripStopTimesCache.get(`${dHit.feedId}:${dHit.tripId}`);
        if (!idx || !rows || rows.length < 2) continue;
        let alightIdx =
          dHit.seq !== undefined
            ? rows.findIndex((r) => r.stopId === dHit.stop.stopId && r.sequence === dHit.seq)
            : -1;
        if (alightIdx < 0) alightIdx = rows.findIndex((r) => r.stopId === dHit.stop.stopId);
        if (alightIdx <= 0) continue;
        const alightSec = rows[alightIdx].arrivalSec;

        for (let j = 0; j < alightIdx; j++) {
          const row = rows[j];
          const sm = getStopFast(dHit.feedId, row.stopId, idx);
          if (!sm) continue;
          if (alightSec !== undefined && row.arrivalSec !== undefined && row.arrivalSec > alightSec) {
            continue;
          }
          const deltaSec =
            alightSec !== undefined && row.arrivalSec !== undefined
              ? Math.max(60, alightSec - row.arrivalSec)
              : (alightIdx - j) * 90;
          const leg2SchedBoardMs = dHit.scheduledMs - deltaSec * 1000;
          const rtBoard2 = resolveStopLiveTiming(
            dHit.feedId,
            dHit.tripId,
            row.stopId,
            leg2SchedBoardMs,
            dHit.delaySec,
          );
          const leg2LiveBoardMs = rtBoard2.liveMs;
          if (leg2LiveBoardMs <= effectiveDepMs) continue;
          if (dHit.timeMs <= leg2LiveBoardMs + Math.max(45_000, deltaSec * 450)) continue;

          const baseLatC = Math.round(sm.lat * 140);
          const baseLonC = Math.round(sm.lon * 140);
          const nearbyOut: OutReachNode[] = [...(outByStopId.get(row.stopId) ?? [])];
          for (let dLatC = -1; dLatC <= 1; dLatC++) {
            for (let dLonC = -1; dLonC <= 1; dLonC++) {
              const bucket = gridBuckets.get(`${baseLatC + dLatC}:${baseLonC + dLonC}`);
              if (bucket) nearbyOut.push(...bucket);
            }
          }

          for (const outNode of nearbyOut) {
            if (outNode.oHit.feedId === dHit.feedId && outNode.oHit.tripId === dHit.tripId) continue;

            const isRailConn = outNode.oHit.vehicleType === 'train' || dHit.vehicleType === 'train';
            if (
              !isRailConn &&
              outNode.oHit.line === dHit.line &&
              outNode.oHit.vehicleType === dHit.vehicleType &&
              outNode.oHit.feedId === dHit.feedId
            ) {
              continue;
            }

            const transferDistM =
              outNode.stopId === row.stopId && outNode.oHit.feedId === dHit.feedId
                ? 0
                : haversineDistanceMeters(outNode.lat, outNode.lon, sm.lat, sm.lon);
            if (transferDistM > (isRailConn ? 780 : 420)) continue;

            const transferAcc = estimateTransferPlatformAccess({
              fromIndex: getIndexForFeed(outNode.oHit.feedId, outNode.oHit.cfg),
              toIndex: getIndexForFeed(dHit.feedId, dHit.cfg),
              fromStopId: outNode.stopId,
              toStopId: row.stopId,
              fromName: outNode.name,
              toName: sm.name,
              fromLat: outNode.lat,
              fromLon: outNode.lon,
              toLat: sm.lat,
              toLon: sm.lon,
              fromType: outNode.oHit.vehicleType,
              toType: dHit.vehicleType,
              sameFeed: outNode.oHit.feedId === dHit.feedId,
              toPlatformLabel: dHit.platformLabel,
            });
            const groundWalkSec = transferDistM > 0 ? Math.round(transferDistM / 1.25) + 20 : 0;
            const transferWalkSec =
              transferDistM === 0
                ? transferAcc.extraDurationSec > 0
                  ? transferAcc.extraDurationSec
                  : 30
                : transferAcc.source === 'gtfs_pathways' && outNode.oHit.feedId === dHit.feedId
                  ? Math.max(groundWalkSec, transferAcc.extraDurationSec)
                  : groundWalkSec + transferAcc.extraDurationSec;
            const transferWalkMs = transferWalkSec * 1000;

            const rawSchedGapSec = Math.round((leg2SchedBoardMs - outNode.schedArrMs) / 1000);
            const rawLiveGapSec = Math.round((leg2LiveBoardMs - outNode.arrMs) / 1000);
            const scheduledMarginSec = Math.round(
              (leg2SchedBoardMs - (outNode.schedArrMs + transferWalkMs)) / 1000,
            );
            const liveMarginSec = Math.round(
              (leg2LiveBoardMs - (outNode.arrMs + transferWalkMs)) / 1000,
            );

            const isUrbanFeederToRail =
              outNode.oHit.vehicleType !== 'train' &&
              !isIntercityCoachFeed(outNode.oHit.feedId, outNode.oHit.cfg) &&
              (dHit.vehicleType === 'train' || isIntercityCoachFeed(dHit.feedId, dHit.cfg));
            // Do NOT include outNode.stopId in comboKey so for the same (leg1, leg2) corridor
            // we keep ONLY the optimal minimum-walk transfer stop (never duplicate backtracking stops).
            // For urban feeders (metro/bus/tram) into a specific train, key by feeder LINE (not tripId)
            // so we keep ONLY the optimal departure right before the train (never 117-min bench waits!).
            const comboKey = isUrbanFeederToRail
              ? `x1|${outNode.oHit.feedId}|${outNode.oHit.line}->${dHit.feedId}|${dHit.tripId}`
              : isRailConn
                ? `x1|${outNode.oHit.feedId}|${outNode.oHit.tripId}->${dHit.feedId}|${dHit.tripId}`
                : `x1|${outNode.oHit.line}->${dHit.line}`;

            const majorHub =
              isRailConn &&
              (isMajorRailStation(outNode.name, getIndexForFeed(outNode.oHit.feedId, outNode.oHit.cfg), outNode.stopId) ||
                isMajorRailStation(sm.name, idx, row.stopId));
            // Allow tight transfers down to 1 min (60s) at the same station/nearby platforms and flag them with a warning banner;
            // only require >= 60s post-walk margin when a real street walk (>150m) separates the stops.
            const isImpossibleTransfer =
              rawLiveGapSec < 60 || (transferDistM > 150 && liveMarginSec < 60);
            const wasScheduledViable =
              rawSchedGapSec >= 60 && (transferDistM <= 150 || scheduledMarginSec >= 60);

            // Detect scheduled coincidences broken by live delay (Leg 1 late) or below 1-min minimum transfer
            if (isImpossibleTransfer) {
              if (wasScheduledViable && leg2SchedBoardMs > effectiveDepMs) {
                const leg1LateMin =
                  typeof outNode.delaySec === 'number' && outNode.delaySec >= 45
                    ? Math.round(outNode.delaySec / 60)
                    : 0;
                const leg2EarlyMin =
                  typeof rtBoard2.delaySec === 'number' && rtBoard2.delaySec <= -45
                    ? Math.abs(Math.round(rtBoard2.delaySec / 60))
                    : 0;
                const reason =
                  leg1LateMin > 0 && leg2EarlyMin > 0
                    ? `${outNode.oHit.line} +${leg1LateMin}m & ${dHit.line} -${leg2EarlyMin}m`
                    : leg1LateMin > 0
                      ? `${outNode.oHit.line} in ritardo +${leg1LateMin} min`
                      : leg2EarlyMin > 0
                        ? `${dHit.line} in anticipo -${leg2EarlyMin} min`
                        : 'margine live insufficiente';
                const prevMissed = missedTransfersByCombo.get(comboKey);
                if (!prevMissed || leg2SchedBoardMs < prevMissed.missedBoardMs) {
                  missedTransfersByCombo.set(comboKey, {
                    missedBoardMs: leg2SchedBoardMs,
                    scheduledMarginSec,
                    liveMarginSec,
                    stopName: sm.name,
                    reason,
                  });
                }
              }
              continue;
            }

            const maxTransferWaitSec = isUrbanFeederToRail
              ? outNode.oHit.vehicleType === 'metro'
                ? 30 * 60
                : 45 * 60
              : isIntercity
                ? 120 * 60
                : isRailConn
                  ? 95 * 60
                  : 55 * 60;
            if (liveMarginSec > maxTransferWaitSec) continue;

            const walkEnd = estimateWalkMetrics(dHit.stop.lat, dHit.stop.lon, to.lat, to.lon);
            const walkEndAcc = estimateStationEndpointAccess({
              index: getIndexForFeed(dHit.feedId, dHit.cfg),
              stopId: dHit.stop.stopId,
              stopName: dHit.stop.stopName,
              vehicleType: dHit.vehicleType,
              externalLat: to.lat,
              externalLon: to.lon,
              direction: 'exit',
            });
            const walkEndSec = walkEnd.durationSec + walkEndAcc.extraDurationSec;
            const totalArrMs = dHit.timeMs + walkEndSec * 1000;
            if (arriveByMs !== undefined && totalArrMs > arriveByMs + 60_000) continue;
            const walkStartAcc = estimateStationEndpointAccess({
              index: getIndexForFeed(outNode.oHit.feedId, outNode.oHit.cfg),
              stopId: outNode.oHit.stop.stopId,
              stopName: outNode.oHit.stop.stopName,
              vehicleType: outNode.oHit.vehicleType,
              externalLat: from.lat,
              externalLon: from.lon,
              direction: 'entry',
              platformLabel: outNode.oHit.platformLabel,
            });
            const walkStartSec =
              estimateWalkMetrics(
                from.lat,
                from.lon,
                outNode.oHit.stop.lat,
                outNode.oHit.stop.lon,
              ).durationSec + walkStartAcc.extraDurationSec;

            const gapMin = Math.max(1, Math.round(rawLiveGapSec / 60));
            let status: TransferSyncStatus = 'safe';
            let note: string | undefined;
            if (scheduledMarginSec < 90 && liveMarginSec >= 90) {
              status = 'rescued';
              note = `Coincidenza presa grazie al timing live (${Math.round(liveMarginSec / 60)} min margine)!`;
            } else if (liveMarginSec < 60) {
              status = 'at_risk';
              note = `Coincidenza molto stretta: ${gapMin} min tra arrivo e partenza`;
            } else if (liveMarginSec < 180 || (majorHub && rawLiveGapSec < 360)) {
              status = 'at_risk';
              note =
                majorHub && rawLiveGapSec < 360
                  ? `Coincidenza stretta in grande stazione (${gapMin} min)`
                  : `Coincidenza stretta: ${Math.max(1, Math.round(liveMarginSec / 60))} min utili dopo il cambio`;
            } else if (liveMarginSec < 300) {
              status = 'tight';
              note = `Cambio veloce (${Math.round(liveMarginSec / 60)} min di margine)`;
            }

            const totalWalkSec = walkStartSec + transferWalkSec + walkEndSec;
            const candGeneralizedScore =
              totalArrMs +
              totalWalkSec * 2_200 +
              Math.max(0, totalArrMs - outNode.oHit.timeMs) * 0.15;
            const curBest = bestTransferByCombo.get(comboKey);
            const curBestScore = curBest
              ? curBest.totalArrMs +
                (curBest.walkSecTotal ?? 0) * 2_200 +
                Math.max(0, curBest.totalArrMs - curBest.oHit.timeMs) * 0.15
              : Number.POSITIVE_INFINITY;
            if (!curBest || candGeneralizedScore < curBestScore) {
              const syncItem: TransferSyncInfo = {
                fromLine: outNode.oHit.line,
                toLine: dHit.line,
                stopName: sm.name,
                scheduledMarginSec,
                liveMarginSec,
                walkSec: transferWalkSec,
                status,
                note,
              };
              const headline =
                status === 'rescued'
                  ? `Cambio possibile grazie al live (+${Math.round(liveMarginSec / 60)} min): ${outNode.oHit.line} → ${dHit.line} a ${sm.name}`
                  : status === 'at_risk'
                    ? `Cambio stretto (${gapMin} min) a ${sm.name}`
                    : status === 'tight'
                      ? `Cambio rapido (${Math.round(liveMarginSec / 60)} min) a ${sm.name}`
                      : `${Math.round(liveMarginSec / 60)} min di cambio a ${sm.name}`;

              bestTransferByCombo.set(comboKey, {
                key: comboKey,
                totalArrMs,
                walkSecTotal: totalWalkSec,
                transfers: 1,
                isDirect: false,
                oHit: outNode.oHit,
                dHit,
                walkStartAcc,
                walkEndAcc,
                coincidenceSummary: {
                  status,
                  headline,
                  transfers: [syncItem],
                },
                midBridge: {
                  firstAlightLat: outNode.lat,
                  firstAlightLon: outNode.lon,
                  firstAlightName: outNode.name,
                  firstAlightStopId: outNode.stopId,
                  firstAlightMs: outNode.arrMs,
                  firstAlightScheduledMs: outNode.schedArrMs,
                  firstAlightDelaySec: outNode.delaySec,
                  transferAcc,
                  secondBoardHit: {
                    ...dHit,
                    stop: {
                      stopId: row.stopId,
                      stopName: sm.name,
                      stopCode: sm.code,
                      feedId: dHit.feedId,
                      vehicleType: dHit.vehicleType,
                      lat: sm.lat,
                      lon: sm.lon,
                      distanceMeters: 0,
                    },
                    timeMs: leg2LiveBoardMs,
                    scheduledMs: leg2SchedBoardMs,
                    delaySec: rtBoard2.delaySec,
                    seq: row.sequence,
                  },
                },
              });
            }
          }
        }
      }

      // Annotate repaired connections where an earlier coincidence was lost due to live delay/early
      for (const [comboKey, cand] of bestTransferByCombo) {
        const missed = missedTransfersByCombo.get(comboKey);
        const recBoardMs = cand.midBridge?.secondBoardHit.timeMs;
        if (missed && recBoardMs && missed.missedBoardMs < recBoardMs && cand.coincidenceSummary) {
          cand.coincidenceSummary.status = 'missed';
          cand.coincidenceSummary.headline = `Coincidenza delle ${formatRomeClock(missed.missedBoardMs)} persa (${missed.reason}) → agganciata delle ${formatRomeClock(recBoardMs)}`;
          if (cand.coincidenceSummary.transfers[0]) {
            cand.coincidenceSummary.transfers[0].status = 'missed';
            cand.coincidenceSummary.transfers[0].scheduledMarginSec = missed.scheduledMarginSec;
            cand.coincidenceSummary.transfers[0].missedConnectionTimeMs = missed.missedBoardMs;
            cand.coincidenceSummary.transfers[0].recoveredDepartureMs = recBoardMs;
            cand.coincidenceSummary.transfers[0].note = `${missed.reason}: recupero automatico sulla corsa delle ${formatRomeClock(recBoardMs)}`;
          }
        }
      }

      const sortedBestTransfers = Array.from(bestTransferByCombo.values()).sort(
        (a, b) =>
          a.totalArrMs +
          (a.walkSecTotal ?? 0) * 1_800 -
          (b.totalArrMs + (b.walkSecTotal ?? 0) * 1_800),
      );
      const onwardTripCounts = new Map<string, number>();
      const keptBestTransfers: CandidatePlan[] = [];
      for (const cand of sortedBestTransfers) {
        const onwardKey = `${cand.dHit.feedId}|${cand.dHit.tripId}`;
        const cnt = onwardTripCounts.get(onwardKey) ?? 0;
        if (cnt >= 4) continue;
        onwardTripCounts.set(onwardKey, cnt + 1);
        keptBestTransfers.push(cand);
        if (keptBestTransfers.length >= 40) break;
      }
      transferPlans.push(...keptBestTransfers);

      // 2b. Urban <-> Train/Intercity Coach <-> Urban 2-transfer synchronization (for rail/coach corridors across cities)
      if (hasRailCandidate && straightDistM >= 5_500) {
        const bestPairByTrip = new Map<string, { trainO: SchedStopHit; trainD: SchedStopHit; accessDist: number }>();
        for (const tO of originHits) {
          if (tO.vehicleType !== 'train' && !isIntercityCoachFeed(tO.feedId, tO.cfg)) continue;
          const dMatches = destByTrip.get(`${tO.feedId}|${tO.tripId}`) ?? [];
          for (const tD of dMatches) {
            const railSchedMs = Math.max(120_000, tD.scheduledMs - tO.scheduledMs);
            if (tD.timeMs <= tO.timeMs + Math.max(120_000, railSchedMs * 0.45)) continue;
            if (tO.seq !== undefined && tD.seq !== undefined && tD.seq <= tO.seq) continue;
            const accessDist =
              haversineDistanceMeters(from.lat, from.lon, tO.stop.lat, tO.stop.lon) +
              haversineDistanceMeters(tD.stop.lat, tD.stop.lon, to.lat, to.lon);
            const tripK = `${tO.feedId}|${tO.tripId}`;
            const prev = bestPairByTrip.get(tripK);
            if (!prev || accessDist < prev.accessDist) {
              bestPairByTrip.set(tripK, { trainO: tO, trainD: tD, accessDist });
            }
          }
        }
        const classifyPair = (tO: SchedStopHit): 'hs_rail' | 'regional_rail' | 'coach' => {
          if (isLongDistanceRailLine(tO.feedId, tO.line, tO.vehicleType)) return 'hs_rail';
          if (tO.vehicleType === 'train') return 'regional_rail';
          return 'coach';
        };
        const pairBuckets: Record<'hs_rail' | 'regional_rail' | 'coach', Array<{ trainO: SchedStopHit; trainD: SchedStopHit }>> = {
          hs_rail: [],
          regional_rail: [],
          coach: [],
        };
        for (const p of Array.from(bestPairByTrip.values()).sort((a, b) => a.trainD.timeMs - b.trainD.timeMs)) {
          pairBuckets[classifyPair(p.trainO)].push({ trainO: p.trainO, trainD: p.trainD });
        }
        const railCorridorPairs: Array<{ trainO: SchedStopHit; trainD: SchedStopHit }> = [];
        let pCursor = 0;
        while (railCorridorPairs.length < 40) {
          let pushed = false;
          for (const key of ['hs_rail', 'regional_rail', 'coach'] as const) {
            if (pCursor < pairBuckets[key].length) {
              railCorridorPairs.push(pairBuckets[key][pCursor]);
              pushed = true;
              if (railCorridorPairs.length >= 40) break;
            }
          }
          if (!pushed) break;
          pCursor++;
        }

        // Index inbound urban nodes starting near destination rail hubs
        interface InReachNode {
          dHit: SchedStopHit;
          stopId: string;
          name: string;
          lat: number;
          lon: number;
          boardMs: number;
          schedBoardMs: number;
          delaySec?: number;
          seq?: number;
        }
        const inGridBuckets = new Map<string, InReachNode[]>();
        const seenInTripInCell = new Set<string>();
        const inCellModeCounts = new Map<string, { metro: number; tram: number; bus: number }>();
        const inCellCorridorCount = new Map<string, number>();
        const transferLoopStartMs = Date.now();
        for (const dHit of pickedIn) {
          if (Date.now() - transferLoopStartMs > 2_800 && bestTransferByCombo.size >= 6) break;
          if (dHit.vehicleType === 'train') continue;
          const idxIn = getIndexForFeed(dHit.feedId, dHit.cfg);
          const rowsIn = this.tripStopTimesCache.get(`${dHit.feedId}:${dHit.tripId}`);
          if (!idxIn || !rowsIn || rowsIn.length < 2) continue;
          const alightIdxIn = rowsIn.findIndex((r) => r.stopId === dHit.stop.stopId);
          if (alightIdxIn <= 0) continue;
          const alightSecIn = rowsIn[alightIdxIn].arrivalSec;
          for (let j = 0; j < alightIdxIn; j++) {
            const r = rowsIn[j];
            const smIn = getStopFast(dHit.feedId, r.stopId, idxIn);
            if (!smIn) continue;
            const dSec =
              alightSecIn !== undefined && r.arrivalSec !== undefined
                ? Math.max(60, alightSecIn - r.arrivalSec)
                : (alightIdxIn - j) * 90;
            const sBoardMs = dHit.scheduledMs - dSec * 1000;
            const rt = resolveStopLiveTiming(dHit.feedId, dHit.tripId, r.stopId, sBoardMs, dHit.delaySec);
            const node: InReachNode = {
              dHit,
              stopId: r.stopId,
              name: smIn.name,
              lat: smIn.lat,
              lon: smIn.lon,
              boardMs: rt.liveMs,
              schedBoardMs: sBoardMs,
              delaySec: rt.delaySec,
              seq: r.sequence,
            };
            const cKey = `${Math.round(smIn.lat * 220)}:${Math.round(smIn.lon * 220)}`;
            const inTripKey = `${cKey}|${dHit.feedId}|${dHit.tripId}`;
            if (seenInTripInCell.has(inTripKey)) continue;
            seenInTripInCell.add(inTripKey);

            let list = inGridBuckets.get(cKey);
            if (!list) {
              list = [];
              inGridBuckets.set(cKey, list);
            }
            let counts = inCellModeCounts.get(cKey);
            if (!counts) {
              counts = { metro: 0, tram: 0, bus: 0 };
              inCellModeCounts.set(cKey, counts);
            }
            const corrCellKey = `${cKey}|${dHit.feedId}|${dHit.line}|${normalizeStopName(dHit.headsign)}`;
            const corrCnt = inCellCorridorCount.get(corrCellKey) ?? 0;
            if (dHit.vehicleType === 'metro') {
              if (counts.metro < 40) {
                counts.metro++;
                list.push(node);
              }
            } else if (dHit.vehicleType === 'tram') {
              if (counts.tram < 24 && corrCnt < 3) {
                counts.tram++;
                inCellCorridorCount.set(corrCellKey, corrCnt + 1);
                list.push(node);
              }
            } else if (counts.bus < 28 && corrCnt < 2) {
              counts.bus++;
              inCellCorridorCount.set(corrCellKey, corrCnt + 1);
              list.push(node);
            }
          }
        }

        const seenRailBridge = new Set<string>();
        let railBridgeAdded = 0;
        for (const { trainO, trainD } of railCorridorPairs) {
          if (railBridgeAdded >= 24) break;
          const bLat = Math.round(trainO.stop.lat * 140);
          const bLon = Math.round(trainO.stop.lon * 140);
          const feeders: OutReachNode[] = [];
          for (let dl = -1; dl <= 1; dl++) {
            for (let dn = -1; dn <= 1; dn++) {
              const bucket = gridBuckets.get(`${bLat + dl}:${bLon + dn}`);
              if (bucket) feeders.push(...bucket);
            }
          }
          const directToTrainM = haversineDistanceMeters(from.lat, from.lon, trainO.stop.lat, trainO.stop.lon);
          const rawValidFeeders = feeders.filter((f) => {
            if (f.oHit.vehicleType === 'train') return false;
            if (f.arrMs <= f.oHit.timeMs + 30_000) return false;
            const originWalkM = haversineDistanceMeters(from.lat, from.lon, f.oHit.stop.lat, f.oHit.stop.lon);
            const dM = haversineDistanceMeters(f.lat, f.lon, trainO.stop.lat, trainO.stop.lon);
            if (dM > 650) return false;
            if (originWalkM + dM >= directToTrainM - 150) return false;
            const wMs = (dM > 0 ? Math.round(dM / 1.25) + 30 : 60) * 1000;
            const rawGapSec = Math.round((trainO.timeMs - f.arrMs) / 1000);
            const mSec = Math.round((trainO.timeMs - (f.arrMs + wMs)) / 1000);
            const minOk = dM <= 150 ? rawGapSec >= 60 : mSec >= 60;
            return minOk && mSec <= 55 * 60;
          });
          const hasCloseFeeder = rawValidFeeders.some(
            (f) => haversineDistanceMeters(from.lat, from.lon, f.oHit.stop.lat, f.oHit.stop.lon) <= 950,
          );
          const feederScore = (f: OutReachNode): number => {
            const originWalkM = haversineDistanceMeters(from.lat, from.lon, f.oHit.stop.lat, f.oHit.stop.lon);
            const transferM = haversineDistanceMeters(f.lat, f.lon, trainO.stop.lat, trainO.stop.lon);
            const waitSec = Math.max(0, (trainO.timeMs - f.arrMs) / 1000);
            const rideSec = Math.max(0, (f.arrMs - f.oHit.timeMs) / 1000);
            const modeBonus = f.oHit.vehicleType === 'metro' ? 90 : f.oHit.vehicleType === 'tram' ? 60 : 0;
            return ((originWalkM + transferM) / 1.25) * 2.4 + waitSec * 0.4 + rideSec * 0.6 - modeBonus;
          };
          const validFeeders = (hasCloseFeeder
            ? rawValidFeeders.filter(
                (f) => haversineDistanceMeters(from.lat, from.lon, f.oHit.stop.lat, f.oHit.stop.lon) <= 950,
              )
            : rawValidFeeders
          ).sort((a, b) => feederScore(a) - feederScore(b));

          const eLat = Math.round(trainD.stop.lat * 220);
          const eLon = Math.round(trainD.stop.lon * 220);
          const egresses: InReachNode[] = [];
          for (let dl = -1; dl <= 1; dl++) {
            for (let dn = -1; dn <= 1; dn++) {
              const bucket = inGridBuckets.get(`${eLat + dl}:${eLon + dn}`);
              if (bucket) egresses.push(...bucket);
            }
          }
          const directFromTrainM = haversineDistanceMeters(trainD.stop.lat, trainD.stop.lon, to.lat, to.lon);
          const egressScore = (eg: InReachNode): number => {
            const transferM = haversineDistanceMeters(trainD.stop.lat, trainD.stop.lon, eg.lat, eg.lon);
            const destWalkM = haversineDistanceMeters(eg.dHit.stop.lat, eg.dHit.stop.lon, to.lat, to.lon);
            const modeBonus = eg.dHit.vehicleType === 'metro' ? 90 : eg.dHit.vehicleType === 'tram' ? 60 : 0;
            return (eg.dHit.timeMs - trainD.timeMs) / 1000 + ((transferM + destWalkM) / 1.25) * 2.4 - modeBonus;
          };
          const validEgresses =
            directFromTrainM <= 450
              ? []
              : egresses
                  .filter((eg) => {
                    if (eg.dHit.timeMs <= eg.boardMs + 30_000) return false;
                    const dM = haversineDistanceMeters(trainD.stop.lat, trainD.stop.lon, eg.lat, eg.lon);
                    if (dM > 650) return false;
                    const destWalkM = haversineDistanceMeters(eg.dHit.stop.lat, eg.dHit.stop.lon, to.lat, to.lon);
                    if (dM + destWalkM >= directFromTrainM - 150) return false;
                    const wMs = (dM > 0 ? Math.round(dM / 1.25) + 30 : 60) * 1000;
                    const rawGapSec = Math.round((eg.boardMs - trainD.timeMs) / 1000);
                    const mSec = Math.round((eg.boardMs - (trainD.timeMs + wMs)) / 1000);
                    const minOk = dM <= 150 ? rawGapSec >= 60 : mSec >= 60;
                    return minOk && mSec <= 45 * 60;
                  })
                  .sort((a, b) => egressScore(a) - egressScore(b));

          const bestE = validEgresses[0];
          if (!bestE) continue;

          // Keep up to 2 distinct feeder lines per train/coach pair (e.g. Tram 13 -> FR -> M3 and Bus 55 -> FR -> M3)
          const distinctFeeders: OutReachNode[] = [];
          const seenFeederLines = new Set<string>();
          for (const candF of validFeeders) {
            const flKey = `${candF.oHit.feedId}|${candF.oHit.line.trim().toUpperCase()}`;
            if (seenFeederLines.has(flKey)) continue;
            seenFeederLines.add(flKey);
            distinctFeeders.push(candF);
            if (distinctFeeders.length >= 2) break;
          }
          if (distinctFeeders.length === 0) continue;

          for (const bestF of distinctFeeders) {
            if (railBridgeAdded >= 24) break;
            const bridgeKey = `r2|${bestF.oHit.line}->${trainO.tripId || trainO.line}->${bestE.dHit.line}`;
            if (seenRailBridge.has(bridgeKey)) continue;
            seenRailBridge.add(bridgeKey);

          const w1Dist = haversineDistanceMeters(bestF.lat, bestF.lon, trainO.stop.lat, trainO.stop.lon);
          const railEntryAcc = estimateTransferPlatformAccess({
            fromIndex: getIndexForFeed(bestF.oHit.feedId, bestF.oHit.cfg),
            toIndex: getIndexForFeed(trainO.feedId, trainO.cfg),
            fromStopId: bestF.stopId,
            toStopId: trainO.stop.stopId,
            fromName: bestF.name,
            toName: trainO.stop.stopName,
            fromLat: bestF.lat,
            fromLon: bestF.lon,
            toLat: trainO.stop.lat,
            toLon: trainO.stop.lon,
            fromType: bestF.oHit.vehicleType,
            toType: trainO.vehicleType,
            sameFeed: bestF.oHit.feedId === trainO.feedId,
            toPlatformLabel: trainO.platformLabel,
          });
          const w1Sec =
            (w1Dist > 0 ? Math.round(w1Dist / 1.25) + 20 : 30) + railEntryAcc.extraDurationSec;
          const m1LiveSec = Math.round((trainO.timeMs - (bestF.arrMs + w1Sec * 1000)) / 1000);
          const m1SchedSec = Math.round((trainO.scheduledMs - (bestF.schedArrMs + w1Sec * 1000)) / 1000);

          const w2Dist = haversineDistanceMeters(trainD.stop.lat, trainD.stop.lon, bestE.lat, bestE.lon);
          const railExitAcc = estimateTransferPlatformAccess({
            fromIndex: getIndexForFeed(trainD.feedId, trainD.cfg),
            toIndex: getIndexForFeed(bestE.dHit.feedId, bestE.dHit.cfg),
            fromStopId: trainD.stop.stopId,
            toStopId: bestE.stopId,
            fromName: trainD.stop.stopName,
            toName: bestE.name,
            fromLat: trainD.stop.lat,
            fromLon: trainD.stop.lon,
            toLat: bestE.lat,
            toLon: bestE.lon,
            fromType: trainD.vehicleType,
            toType: bestE.dHit.vehicleType,
            sameFeed: trainD.feedId === bestE.dHit.feedId,
          });
          const w2Sec =
            (w2Dist > 0 ? Math.round(w2Dist / 1.25) + 20 : 30) + railExitAcc.extraDurationSec;
          const m2LiveSec = Math.round((bestE.boardMs - (trainD.timeMs + w2Sec * 1000)) / 1000);
          const m2SchedSec = Math.round((bestE.schedBoardMs - (trainD.scheduledMs + w2Sec * 1000)) / 1000);

          const minMargin = Math.min(m1LiveSec, m2LiveSec);
          const syncStatus: TransferSyncStatus =
            m1SchedSec < 120 && m1LiveSec >= 120
              ? 'rescued'
              : minMargin < 180
                ? 'at_risk'
                : minMargin < 300
                  ? 'tight'
                  : 'safe';

          const endWalkAcc = estimateStationEndpointAccess({
            index: getIndexForFeed(bestE.dHit.feedId, bestE.dHit.cfg),
            stopId: bestE.dHit.stop.stopId,
            stopName: bestE.dHit.stop.stopName,
            vehicleType: bestE.dHit.vehicleType,
            externalLat: to.lat,
            externalLon: to.lon,
            direction: 'exit',
          });
          const startWalkAcc = estimateStationEndpointAccess({
            index: getIndexForFeed(bestF.oHit.feedId, bestF.oHit.cfg),
            stopId: bestF.oHit.stop.stopId,
            stopName: bestF.oHit.stop.stopName,
            vehicleType: bestF.oHit.vehicleType,
            externalLat: from.lat,
            externalLon: from.lon,
            direction: 'entry',
            platformLabel: bestF.oHit.platformLabel,
          });
          const endWalkSec =
            estimateWalkMetrics(bestE.dHit.stop.lat, bestE.dHit.stop.lon, to.lat, to.lon).durationSec +
            endWalkAcc.extraDurationSec;
          const startWalkSec =
            estimateWalkMetrics(from.lat, from.lon, bestF.oHit.stop.lat, bestF.oHit.stop.lon).durationSec +
            startWalkAcc.extraDurationSec;
          const totArrMs = bestE.dHit.timeMs + endWalkSec * 1000;
          if (arriveByMs !== undefined && totArrMs > arriveByMs + 60_000) continue;

          transferPlans.push({
            key: bridgeKey,
            totalArrMs: totArrMs,
            walkSecTotal: startWalkSec + w1Sec + w2Sec + endWalkSec,
            transfers: 2,
            isDirect: false,
            oHit: bestF.oHit,
            dHit: bestE.dHit,
            walkStartAcc: startWalkAcc,
            walkEndAcc: endWalkAcc,
            coincidenceSummary: {
              status: syncStatus,
              headline: `Treno ${trainO.line}: ${Math.round(m1LiveSec / 60)} min e ${Math.round(m2LiveSec / 60)} min per cambiare`,
              transfers: [
                {
                  fromLine: bestF.oHit.line,
                  toLine: trainO.line,
                  stopName: trainO.stop.stopName,
                  scheduledMarginSec: m1SchedSec,
                  liveMarginSec: m1LiveSec,
                  walkSec: w1Sec,
                  status: m1SchedSec < 120 && m1LiveSec >= 120 ? 'rescued' : m1LiveSec < 180 ? 'at_risk' : m1LiveSec < 300 ? 'tight' : 'safe',
                },
                {
                  fromLine: trainD.line,
                  toLine: bestE.dHit.line,
                  stopName: trainD.stop.stopName,
                  scheduledMarginSec: m2SchedSec,
                  liveMarginSec: m2LiveSec,
                  walkSec: w2Sec,
                  status: m2SchedSec < 120 && m2LiveSec >= 120 ? 'rescued' : m2LiveSec < 180 ? 'at_risk' : m2LiveSec < 300 ? 'tight' : 'safe',
                },
              ],
            },
            midBridge: {
              firstAlightLat: bestF.lat,
              firstAlightLon: bestF.lon,
              firstAlightName: bestF.name,
              firstAlightStopId: bestF.stopId,
              firstAlightMs: bestF.arrMs,
              firstAlightScheduledMs: bestF.schedArrMs,
              firstAlightDelaySec: bestF.delaySec,
              secondBoardHit: {
                ...bestE.dHit,
                stop: {
                  stopId: bestE.stopId,
                  stopName: bestE.name,
                  feedId: bestE.dHit.feedId,
                  vehicleType: bestE.dHit.vehicleType,
                  lat: bestE.lat,
                  lon: bestE.lon,
                  distanceMeters: 0,
                },
                timeMs: bestE.boardMs,
                scheduledMs: bestE.schedBoardMs,
                delaySec: bestE.delaySec,
                seq: bestE.seq,
              },
              thirdRailBridge: {
                railBoardHit: trainO,
                railAlightLat: trainD.stop.lat,
                railAlightLon: trainD.stop.lon,
                railAlightName: trainD.stop.stopName,
                railAlightStopId: trainD.stop.stopId,
                railAlightMs: trainD.timeMs,
                railAlightScheduledMs: trainD.scheduledMs,
                railAlightDelaySec: trainD.delaySec,
                railEntryAcc,
                railExitAcc,
              },
            },
          });
            railBridgeAdded++;
          }
        }
      }

      // 2c. General 2-transfer RAPTOR bridge via A2 SQLite pattern intersection (Q1: Bus -> Metro -> Tram / 3-leg urban & regional)
      if (
        this.sqliteStore.enabled &&
        bestDirectByLine.size < 4 &&
        transferPlans.length < 10 &&
        outByStopId.size > 0 &&
        pickedIn.length > 0
      ) {
        try {
          const allOutNodes: OutReachNode[] = [];
          const candidateMidFeedIds = new Set<string>();
          for (const nodes of outByStopId.values()) {
            const best = nodes.reduce((a, b) => (a.arrMs < b.arrMs ? a : b));
            allOutNodes.push(best);
            candidateMidFeedIds.add(best.oHit.feedId);
          }

          const inBestByFeedStop = new Map<string, { dHit: SchedStopHit; stopId: string; name: string; lat: number; lon: number; boardMs: number; schedBoardMs: number; seq?: number }>();
          const transferLoopStartMs = Date.now();
      for (const dHit of pickedIn) {
        if (Date.now() - transferLoopStartMs > 2_800 && bestTransferByCombo.size >= 6) break;
            candidateMidFeedIds.add(dHit.feedId);
            const idxIn = getIndexForFeed(dHit.feedId, dHit.cfg);
            const rowsIn = this.tripStopTimesCache.get(`${dHit.feedId}:${dHit.tripId}`);
            if (!idxIn || !rowsIn || rowsIn.length < 2) continue;
            const alightIdxIn = rowsIn.findIndex((r) => r.stopId === dHit.stop.stopId);
            if (alightIdxIn <= 0) continue;
            const alightSecIn = rowsIn[alightIdxIn].arrivalSec;
            for (let j = 0; j < alightIdxIn; j++) {
              const r = rowsIn[j];
              const smIn = getStopFast(dHit.feedId, r.stopId, idxIn);
              if (!smIn) continue;
              const dSec =
                alightSecIn !== undefined && r.arrivalSec !== undefined
                  ? Math.max(60, alightSecIn - r.arrivalSec)
                  : (alightIdxIn - j) * 90;
              const sBoardMs = dHit.scheduledMs - dSec * 1000;
              if (sBoardMs <= effectiveDepMs + 180_000) continue;
              const k = `${dHit.feedId}|${r.stopId}`;
              const prev = inBestByFeedStop.get(k);
              if (!prev || sBoardMs > prev.schedBoardMs) {
                inBestByFeedStop.set(k, {
                  dHit,
                  stopId: r.stopId,
                  name: smIn.name,
                  lat: smIn.lat,
                  lon: smIn.lon,
                  boardMs: sBoardMs + (dHit.delaySec ?? 0) * 1000,
                  schedBoardMs: sBoardMs,
                  seq: r.sequence,
                });
              }
            }
          }

          const allInNodes = Array.from(inBestByFeedStop.values());
          const majorHubRe =
            /\b(?:CENTRALE|PORTA\s+NUOVA|PORTA\s+SUSA|GARIBALDI|TERMINI|TIBURTINA|MESTRE|BRIGNOLE|PRINCIPE|SMN|S\.?\s*M\.?\s*NOVELLA|LINGOTTO|ROGOREDO|LAMBRATE|BOVISA|CADORNA|BOLOGNA|VERONA|PADOVA|FIRENZE|GENOVA|NAPOLI|VENEZIA|TORINO|MILANO|ROMA)\b/i;
          const maxQ1WaitSec = isIntercity ? 120 * 60 : isLongTrip ? 75 * 60 : 40 * 60;
          const hubRadiusM = isIntercity ? 550 : 320;
          const hubDegLat = hubRadiusM / 111_000;
          const hubDegLon = hubRadiusM / 78_000;

          const seenQ1 = new Set<string>();
          for (const feedId of candidateMidFeedIds) {
            if (transferPlans.length >= 12) break;
            const cfg = this.feedsById.get(feedId);
            if (!cfg || !this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl)) continue;
            const idxFeed = getIndexForFeed(feedId, cfg);

            // Rank outbound/inbound nodes prioritizing major rail hubs + progress toward destination
            const topOut = [...allOutNodes]
              .sort((a, b) => {
                const aSame = a.oHit.feedId === feedId ? 0 : 1;
                const bSame = b.oHit.feedId === feedId ? 0 : 1;
                if (aSame !== bSame) return aSame - bSame;
                const aHub = majorHubRe.test(a.name) ? 0 : 1;
                const bHub = majorHubRe.test(b.name) ? 0 : 1;
                if (aHub !== bHub) return aHub - bHub;
                return (
                  haversineDistanceMeters(a.lat, a.lon, to.lat, to.lon) -
                  haversineDistanceMeters(b.lat, b.lon, to.lat, to.lon)
                );
              })
              .slice(0, 48);

            const inCandidates = [...allInNodes]
              .sort((a, b) => {
                const aSame = a.dHit.feedId === feedId ? 0 : 1;
                const bSame = b.dHit.feedId === feedId ? 0 : 1;
                if (aSame !== bSame) return aSame - bSame;
                const aHub = majorHubRe.test(a.name) ? 0 : 1;
                const bHub = majorHubRe.test(b.name) ? 0 : 1;
                if (aHub !== bHub) return aHub - bHub;
                return (
                  haversineDistanceMeters(a.lat, a.lon, from.lat, from.lon) -
                  haversineDistanceMeters(b.lat, b.lon, from.lat, from.lon)
                );
              })
              .slice(0, 48);

            if (topOut.length === 0 || inCandidates.length === 0) continue;

            const dayInfoQ1 = getZonedDayInfo(idxFeed?.agencyTimezone, effectiveDepMs);
            const activeSvcs = this.sqliteStore.getActiveServiceIdsWithWeekdayFallback(
              feedId,
              dayInfoQ1.today,
              dayInfoQ1.weekdayIdx,
            );
            const minSec = Math.max(0, Math.floor((Math.min(...topOut.map((o) => o.arrMs)) - dayInfoQ1.midnightEpochMs) / 1000) + 60);
            const maxSec = Math.min(115_200, Math.ceil((Math.max(...inCandidates.map((n) => n.boardMs)) - dayInfoQ1.midnightEpochMs) / 1000) - 60);
            if (maxSec <= minSec) continue;

            // Expand hub stops within hubRadiusM via SQLite R-Tree (works both same-feed and cross-feed!)
            const outExpanded = new Map<string, { node: OutReachNode; walkSec: number }>();
            for (const o of topOut) {
              if (o.oHit.feedId === feedId && !outExpanded.has(o.stopId)) {
                outExpanded.set(o.stopId, { node: o, walkSec: 30 });
              }
              const nearby = this.sqliteStore.queryStopsInBBox(
                feedId,
                o.lat - hubDegLat,
                o.lat + hubDegLat,
                o.lon - hubDegLon,
                o.lon + hubDegLon,
              );
              if (!nearby) continue;
              for (const nr of nearby) {
                if (outExpanded.size >= 90) break;
                const dM = haversineDistanceMeters(o.lat, o.lon, nr.meta.lat, nr.meta.lon);
                if (dM > hubRadiusM) continue;
                const wSec = Math.round(dM / 1.25) + 30;
                const prev = outExpanded.get(nr.stopId);
                if (!prev || o.arrMs + wSec * 1000 < prev.node.arrMs + prev.walkSec * 1000) {
                  outExpanded.set(nr.stopId, { node: o, walkSec: wSec });
                }
              }
            }

            type InCand = (typeof inCandidates)[number];
            const inExpanded = new Map<string, { node: InCand; walkSec: number }>();
            for (const ic of inCandidates) {
              if (ic.dHit.feedId === feedId && !inExpanded.has(ic.stopId)) {
                inExpanded.set(ic.stopId, { node: ic, walkSec: 30 });
              }
              const nearby = this.sqliteStore.queryStopsInBBox(
                feedId,
                ic.lat - hubDegLat,
                ic.lat + hubDegLat,
                ic.lon - hubDegLon,
                ic.lon + hubDegLon,
              );
              if (!nearby) continue;
              for (const nr of nearby) {
                if (inExpanded.size >= 90) break;
                const dM = haversineDistanceMeters(ic.lat, ic.lon, nr.meta.lat, nr.meta.lon);
                if (dM > hubRadiusM) continue;
                const wSec = Math.round(dM / 1.25) + 30;
                const prev = inExpanded.get(nr.stopId);
                if (!prev || ic.boardMs - wSec * 1000 > prev.node.boardMs - prev.walkSec * 1000) {
                  inExpanded.set(nr.stopId, { node: ic, walkSec: wSec });
                }
              }
            }

            if (outExpanded.size === 0 || inExpanded.size === 0) continue;

            const midTrips = this.sqliteStore.findConnectingPatternTrips(
              feedId,
              Array.from(outExpanded.keys()),
              Array.from(inExpanded.keys()),
              minSec,
              maxSec,
              activeSvcs,
              24,
            );

            for (const mt of midTrips) {
              const fExp = outExpanded.get(mt.boardStopId);
              const eExp = inExpanded.get(mt.alightStopId);
              if (!fExp || !eExp) continue;
              const fNode = fExp.node;
              const eNode = eExp.node;
              if (mt.tripId === fNode.oHit.tripId || mt.tripId === eNode.dHit.tripId) continue;

              const midBoardMs = dayInfoQ1.midnightEpochMs + mt.boardSec * 1000;
              const midAlightMs = dayInfoQ1.midnightEpochMs + mt.alightSec * 1000;
              const m1Sec = Math.round((midBoardMs - fNode.arrMs) / 1000) - fExp.walkSec;
              const m2Sec = Math.round((eNode.boardMs - midAlightMs) / 1000) - eExp.walkSec;
              if (m1Sec < 60 || m2Sec < 60 || m1Sec > maxQ1WaitSec || m2Sec > maxQ1WaitSec) continue;

              const classifiedMid = cfg.classify
                ? cfg.classify(mt.shortName, mt.longName, mt.routeType)
                : undefined;
              const midLine = classifiedMid?.cleanRoute || mt.shortName;
              const midType = classifiedMid?.type ?? cfg.defaultType;
              const q1Key = `x2|${fNode.oHit.line}->${midLine}->${eNode.dHit.line}`;
              if (seenQ1.has(q1Key)) continue;
              seenQ1.add(q1Key);

              const midBoardMeta = idxFeed?.stops.get(mt.boardStopId);
              const midAlightMeta = idxFeed?.stops.get(mt.alightStopId);
              if (!midBoardMeta || !midAlightMeta) continue;

              const endWalkSec = estimateWalkMetrics(eNode.dHit.stop.lat, eNode.dHit.stop.lon, to.lat, to.lon).durationSec;
              const startWalkSec = estimateWalkMetrics(from.lat, from.lon, fNode.oHit.stop.lat, fNode.oHit.stop.lon).durationSec;
              const totArrMs = eNode.dHit.timeMs + endWalkSec * 1000;
              if (arriveByMs !== undefined && totArrMs > arriveByMs + 60_000) continue;

              const minM = Math.min(m1Sec, m2Sec);
              const q1Status: TransferSyncStatus = minM < 180 ? 'at_risk' : minM < 300 ? 'tight' : 'safe';
              transferPlans.push({
                key: q1Key,
                totalArrMs: totArrMs,
                walkSecTotal: startWalkSec + 90 + endWalkSec,
                transfers: 2,
                isDirect: false,
                oHit: fNode.oHit,
                dHit: eNode.dHit,
                coincidenceSummary: {
                  status: q1Status,
                  headline: `${fNode.oHit.line} → ${midLine} → ${eNode.dHit.line} (${Math.round(m1Sec / 60)}m / ${Math.round(m2Sec / 60)}m cambio)`,
                  transfers: [
                    {
                      fromLine: fNode.oHit.line,
                      toLine: midLine,
                      stopName: fNode.name,
                      scheduledMarginSec: m1Sec,
                      liveMarginSec: m1Sec,
                      walkSec: 45,
                      status: m1Sec < 180 ? 'at_risk' : m1Sec < 300 ? 'tight' : 'safe',
                    },
                    {
                      fromLine: midLine,
                      toLine: eNode.dHit.line,
                      stopName: eNode.name,
                      scheduledMarginSec: m2Sec,
                      liveMarginSec: m2Sec,
                      walkSec: 45,
                      status: m2Sec < 180 ? 'at_risk' : m2Sec < 300 ? 'tight' : 'safe',
                    },
                  ],
                },
                midBridge: {
                  firstAlightLat: fNode.lat,
                  firstAlightLon: fNode.lon,
                  firstAlightName: fNode.name,
                  firstAlightStopId: fNode.stopId,
                  firstAlightMs: fNode.arrMs,
                  firstAlightScheduledMs: fNode.schedArrMs,
                  firstAlightDelaySec: fNode.delaySec,
                  secondBoardHit: {
                    ...eNode.dHit,
                    stop: {
                      stopId: eNode.stopId,
                      stopName: eNode.name,
                      feedId,
                      vehicleType: eNode.dHit.vehicleType,
                      lat: eNode.lat,
                      lon: eNode.lon,
                      distanceMeters: 0,
                    },
                    timeMs: eNode.boardMs,
                    scheduledMs: eNode.schedBoardMs,
                    seq: eNode.seq,
                  },
                  thirdRailBridge: {
                    railBoardHit: {
                      stop: {
                        stopId: mt.boardStopId,
                        stopName: midBoardMeta.name,
                        stopCode: midBoardMeta.code,
                        feedId,
                        vehicleType: midType,
                        lat: midBoardMeta.lat,
                        lon: midBoardMeta.lon,
                        distanceMeters: 0,
                      },
                      feedId,
                      cfg,
                      tripId: mt.tripId,
                      routeId: mt.routeId,
                      line: midLine,
                      operator: cfg.operator,
                      vehicleType: midType,
                      headsign: mt.headsign,
                      timeMs: midBoardMs,
                      scheduledMs: midBoardMs,
                      seq: mt.boardSeq,
                      isLive: false,
                      shapeId: mt.shapeId,
                    },
                    railAlightLat: midAlightMeta.lat,
                    railAlightLon: midAlightMeta.lon,
                    railAlightName: midAlightMeta.name,
                    railAlightStopId: mt.alightStopId,
                    railAlightMs: midAlightMs,
                    railAlightScheduledMs: midAlightMs,
                  },
                },
              });
            }
          }
        } catch {
          // Non-fatal: 0/1-transfer results remain intact
        }
      }
    }

    const finalDirectCandidates = [
      ...Array.from(bestDirectByLine.values()),
      ...extraDirectByTrip,
    ];
    const directTripWalkMap = new Map<string, number>();
    for (const d of finalDirectCandidates) {
      const walkSec = d.walkSecTotal ?? 0;
      const tripKey = `${d.oHit.feedId}|${d.oHit.tripId}`;
      const lineArrKey = `${d.oHit.line.trim().toUpperCase()}|${Math.round(d.dHit.timeMs / 120_000)}`;
      const prevTripWalk = directTripWalkMap.get(tripKey);
      if (prevTripWalk === undefined || walkSec < prevTripWalk) {
        directTripWalkMap.set(tripKey, walkSec);
      }
      const prevLineWalk = directTripWalkMap.get(lineArrKey);
      if (prevLineWalk === undefined || walkSec < prevLineWalk) {
        directTripWalkMap.set(lineArrKey, walkSec);
      }
    }

    const planOriginLeaveMs = (p: CandidatePlan): number => {
      const originWalkSec =
        estimateWalkMetrics(from.lat, from.lon, p.oHit.stop.lat, p.oHit.stop.lon).durationSec +
        (p.walkStartAcc?.extraDurationSec ?? 0);
      return p.oHit.timeMs - originWalkSec * 1000;
    };

    type CandidateCategory = 'hs_rail' | 'regional_rail' | 'coach' | 'urban_transit';
    const getCandidateCategory = (c: CandidatePlan): CandidateCategory => {
      const cHits: SchedStopHit[] = [c.oHit];
      if (c.midBridge?.secondBoardHit) cHits.push(c.midBridge.secondBoardHit);
      if (c.midBridge?.thirdRailBridge?.railBoardHit) cHits.push(c.midBridge.thirdRailBridge.railBoardHit);
      if (cHits.some((h) => isLongDistanceRailLine(h.feedId, h.line, h.vehicleType))) return 'hs_rail';
      if (cHits.some((h) => h.vehicleType === 'train')) return 'regional_rail';
      if (cHits.some((h) => isIntercityCoachFeed(h.feedId, h.cfg))) return 'coach';
      return 'urban_transit';
    };

    const filteredTransferPlansRaw = transferPlans.filter((t) => {
      const tWalk = t.walkSecTotal ?? 0;
      const tCat = getCandidateCategory(t);
      const tHasMetro =
        t.oHit.vehicleType === 'metro' ||
        t.dHit.vehicleType === 'metro' ||
        t.midBridge?.secondBoardHit?.vehicleType === 'metro';
      const legsToCheck: Array<{ feedId: string; tripId: string; line: string; arrMs: number }> = [
        {
          feedId: t.oHit.feedId,
          tripId: t.oHit.tripId,
          line: t.oHit.line,
          arrMs: t.midBridge?.firstAlightMs ?? t.dHit.timeMs,
        },
      ];
      if (t.midBridge?.secondBoardHit) {
        legsToCheck.push({
          feedId: t.midBridge.secondBoardHit.feedId,
          tripId: t.midBridge.secondBoardHit.tripId,
          line: t.midBridge.secondBoardHit.line,
          arrMs: t.dHit.timeMs,
        });
      }
      if (t.midBridge?.thirdRailBridge) {
        const rb = t.midBridge.thirdRailBridge;
        legsToCheck.push({
          feedId: rb.railBoardHit.feedId,
          tripId: rb.railBoardHit.tripId,
          line: rb.railBoardHit.line,
          arrMs: rb.railAlightMs,
        });
      }
      for (const leg of legsToCheck) {
        const tripKey = `${leg.feedId}|${leg.tripId}`;
        const lineArrKey = `${leg.line.trim().toUpperCase()}|${Math.round(leg.arrMs / 120_000)}`;
        const directWalk = directTripWalkMap.get(tripKey) ?? directTripWalkMap.get(lineArrKey);
        if (directWalk !== undefined) {
          // Never prune a transfer option that meaningfully saves walking (>= 3 min) over direct walk
          if (directWalk - tWalk >= 180) continue;
          if (directWalk <= 300 || directWalk <= tWalk + 120) {
            return false;
          }
        }
      }

      // Category-aware RAPTOR Pareto dominance: fast/expensive HS rail never kills
      // slower/cheaper regional trains or intercity coaches, and regional rail never kills coach.
      const tLeaveMs = planOriginLeaveMs(t);
      for (const d of finalDirectCandidates) {
        const dCat = getCandidateCategory(d);
        if (dCat === 'hs_rail' && (tCat === 'regional_rail' || tCat === 'coach')) continue;
        if (dCat === 'regional_rail' && tCat === 'coach') continue;
        const dWalk = d.walkSecTotal ?? 0;
        if (dWalk - tWalk >= 180) continue;
        const walkOk = dWalk <= 300 || dWalk <= tWalk + 120;
        if (!walkOk) continue;
        if (arriveByMs !== undefined) {
          if (d.totalArrMs <= arriveByMs && planOriginLeaveMs(d) >= tLeaveMs - 120_000) {
            return false;
          }
        } else if (d.totalArrMs <= t.totalArrMs - 360_000) {
          return false;
        }
      }
      void tHasMetro;
      return true;
    });

    // Prune Pareto-dominated and repetitive feeder -> same-final-trip transfer plans.
    const sortedTransfersForPareto = [...filteredTransferPlansRaw].sort((a, b) => {
      if (arriveByMs !== undefined) {
        return (
          a.transfers - b.transfers ||
          planOriginLeaveMs(b) - planOriginLeaveMs(a) ||
          (a.walkSecTotal ?? 0) - (b.walkSecTotal ?? 0)
        );
      }
      return (
        a.transfers - b.transfers ||
        a.totalArrMs - b.totalArrMs ||
        (a.walkSecTotal ?? 0) - (b.walkSecTotal ?? 0) ||
        planOriginLeaveMs(b) - planOriginLeaveMs(a)
      );
    });
    const paretoTransferPlans: CandidatePlan[] = [];
    const finalTripVariantCount = new Map<string, number>();
    for (const cand of sortedTransfersForPareto) {
      const cLeaveMs = planOriginLeaveMs(cand);
      const cWalk = cand.walkSecTotal ?? 0;
      const cCat = getCandidateCategory(cand);
      const dominated = paretoTransferPlans.some((kept) => {
        if (kept.transfers > cand.transfers) return false;
        const kCat = getCandidateCategory(kept);
        if (kCat === 'hs_rail' && cCat !== 'hs_rail') return false;
        if (kCat === 'regional_rail' && cCat === 'coach') return false;
        // Risky tight connections (< 6 min buffer) never Pareto-dominate a safer onward trip
        if (kept.coincidenceSummary?.status === 'at_risk' && kept.dHit.tripId !== cand.dHit.tripId) {
          return false;
        }
        const kLeaveMs = planOriginLeaveMs(kept);
        const kWalk = kept.walkSecTotal ?? 0;
        const sameFinalTrip =
          kept.dHit.feedId === cand.dHit.feedId && kept.dHit.tripId === cand.dHit.tripId;
        if (sameFinalTrip) {
          // On the exact same onward vehicle, keep alternative feeder lines departing within 8 min
          const sameFeederLine =
            kept.oHit.feedId === cand.oHit.feedId &&
            kept.oHit.line.trim().toUpperCase() === cand.oHit.line.trim().toUpperCase();
          if (sameFeederLine) {
            return kLeaveMs >= cLeaveMs - 60_000 && kWalk <= cWalk + 90;
          }
          return kLeaveMs >= cLeaveMs + 480_000 && kWalk <= cWalk + 90;
        }
        return (
          kept.totalArrMs <= cand.totalArrMs - 4 * 60_000 &&
          kLeaveMs >= cLeaveMs - 60_000 &&
          kWalk <= cWalk + 90
        );
      });
      if (dominated) continue;

      const finalTripKey = `${cand.dHit.feedId}|${cand.dHit.tripId}|${Math.round(cand.totalArrMs / 120_000)}`;
      const countForTrip = finalTripVariantCount.get(finalTripKey) ?? 0;
      if (countForTrip >= 3) continue;
      finalTripVariantCount.set(finalTripKey, countForTrip + 1);
      paretoTransferPlans.push(cand);
    }

    const allCandidates = [
      ...finalDirectCandidates,
      ...paretoTransferPlans,
    ];
    // Never emit absurd multi-kilometer walking transit legs (e.g. 102 min across Milan)
    const walkCappedCandidates = allCandidates.filter((c) => {
      const totalWalk = c.walkSecTotal ?? 0;
      if (totalWalk > 3300) return false;
      const startWalk = estimateWalkMetrics(from.lat, from.lon, c.oHit.stop.lat, c.oHit.stop.lon).durationSec;
      const endWalk = estimateWalkMetrics(c.dHit.stop.lat, c.dHit.stop.lon, to.lat, to.lon).durationSec;
      if (startWalk > 2100 || endWalk > 2100) return false;
      return true;
    });
    const basePool = walkCappedCandidates.length > 0 ? walkCappedCandidates : allCandidates.filter((c) => (c.walkSecTotal ?? 0) <= 3600);
    const hasReasonableWalk = basePool.some((c) => (c.walkSecTotal ?? 0) <= 1350);
    const filteredCandidates = hasReasonableWalk
      ? basePool.filter((c) => (c.walkSecTotal ?? 0) <= 2700)
      : basePool;

    const hasRapidMode = (c: CandidatePlan): boolean =>
      c.oHit.vehicleType === 'metro' ||
      c.oHit.vehicleType === 'tram' ||
      c.dHit.vehicleType === 'metro' ||
      c.dHit.vehicleType === 'tram' ||
      c.midBridge?.secondBoardHit?.vehicleType === 'metro' ||
      c.midBridge?.secondBoardHit?.vehicleType === 'tram';

    const scoredCandidates = filteredCandidates.sort((a, b) => {
      const aWalk = a.walkSecTotal ?? 0;
      const bWalk = b.walkSecTotal ?? 0;
      const aWalkPen =
        aWalk * 1_600 +
        (aWalk > 480 ? (aWalk - 480) * 2_600 : 0) +
        (aWalk > 900 ? (aWalk - 900) * 2_500 : 0);
      const bWalkPen =
        bWalk * 1_600 +
        (bWalk > 480 ? (bWalk - 480) * 2_600 : 0) +
        (bWalk > 900 ? (bWalk - 900) * 2_500 : 0);
      const aDurPen = Math.max(0, a.totalArrMs - a.oHit.timeMs) * 0.12;
      const bDurPen = Math.max(0, b.totalArrMs - b.oHit.timeMs) * 0.12;
      // Mode-aware transfer penalty: rapid metro/tram transfers shouldn't lose to 1+ km walks
      const aTransferPen = a.transfers * (hasRapidMode(a) ? 300_000 : 480_000);
      const bTransferPen = b.transfers * (hasRapidMode(b) ? 300_000 : 480_000);
      if (arriveByMs !== undefined) {
        const aScore = arriveByMs - a.totalArrMs + aTransferPen + aWalkPen;
        const bScore = arriveByMs - b.totalArrMs + bTransferPen + bWalkPen;
        return aScore - bScore;
      }
      return (
        a.totalArrMs +
        aTransferPen +
        aWalkPen +
        aDurPen -
        (b.totalArrMs + bTransferPen + bWalkPen + bDurPen)
      );
    });

    const corridorSig = (c: CandidatePlan): string => {
      const parts: string[] = [c.oHit.line.trim().toUpperCase()];
      if (c.midBridge?.thirdRailBridge) {
        parts.push(c.midBridge.thirdRailBridge.railBoardHit.line.trim().toUpperCase());
      }
      if (c.midBridge?.secondBoardHit) {
        parts.push(c.midBridge.secondBoardHit.line.trim().toUpperCase());
      }
      return parts.join('->');
    };

    const maxOut = options?.maxOptions ?? 24;
    let chosen: CandidatePlan[];
    if (straightDistM >= 25_000 && scoredCandidates.length > maxOut * 0.4) {
      // Reserve diversity slots on intercity routes so Regionale/IC and Coach (FlixBus)
      // always appear alongside Frecciarossa / Italo, with max 2 departures per exact corridor first.
      const quotas: Record<CandidateCategory, number> = {
        hs_rail: 6,
        regional_rail: 6,
        coach: 6,
        urban_transit: 2,
      };
      const pickedSet = new Set<CandidatePlan>();
      const counts: Record<CandidateCategory, number> = {
        hs_rail: 0,
        regional_rail: 0,
        coach: 0,
        urban_transit: 0,
      };
      const sigCounts = new Map<string, number>();
      chosen = [];
      for (const c of scoredCandidates) {
        if (chosen.length >= maxOut) break;
        const cat = getCandidateCategory(c);
        const sig = corridorSig(c);
        const sc = sigCounts.get(sig) ?? 0;
        if (counts[cat] < quotas[cat] && sc < 2) {
          counts[cat]++;
          sigCounts.set(sig, sc + 1);
          pickedSet.add(c);
          chosen.push(c);
        }
      }
      for (const c of scoredCandidates) {
        if (chosen.length >= maxOut) break;
        if (!pickedSet.has(c)) chosen.push(c);
      }
    } else {
      // Urban/regional: first pass takes max 2 departures per distinct corridor so frequent metro/bus lines
      // don't crowd out alternative routes (e.g. M2->Tram 9, M3->Tram 9, Tram 15->M1, Bus 56->M1).
      const pickedSet = new Set<CandidatePlan>();
      const sigCounts = new Map<string, number>();
      chosen = [];
      for (const c of scoredCandidates) {
        if (chosen.length >= maxOut) break;
        const sig = corridorSig(c);
        const sc = sigCounts.get(sig) ?? 0;
        if (sc < 2) {
          sigCounts.set(sig, sc + 1);
          pickedSet.add(c);
          chosen.push(c);
        }
      }
      for (const c of scoredCandidates) {
        if (chosen.length >= maxOut) break;
        if (!pickedSet.has(c)) chosen.push(c);
      }
    }

    // Preload ALL stop_times & stop metadata for chosen options in 1 batched pass per feed
    const chosenTripsByCfg = new Map<TransitFeedConfig, Set<string>>();
    const addChosenTrip = (hit: SchedStopHit) => {
      let s = chosenTripsByCfg.get(hit.cfg);
      if (!s) {
        s = new Set<string>();
        chosenTripsByCfg.set(hit.cfg, s);
      }
      s.add(hit.tripId);
    };
    for (const c of chosen) {
      addChosenTrip(c.oHit);
      if (c.midBridge?.secondBoardHit) addChosenTrip(c.midBridge.secondBoardHit);
      if (c.midBridge?.thirdRailBridge?.railBoardHit) addChosenTrip(c.midBridge.thirdRailBridge.railBoardHit);
    }
    await Promise.all(
      Array.from(chosenTripsByCfg.entries()).map(([cfg, tids]) =>
        this.loadBatchTripStopTimes(cfg, tids),
      ),
    );
    if (this.sqliteStore.enabled) {
      for (const [cfg, tids] of chosenTripsByCfg) {
        if (!this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) continue;
        const existingMap = prefetchedStopsByFeed.get(cfg.id) ?? new Map<string, GtfsStopMeta>();
        const neededStopIds = new Set<string>();
        for (const tid of tids) {
          const rows = this.tripStopTimesCache.get(`${cfg.id}:${tid}`);
          if (!rows) continue;
          for (const r of rows) {
            if (!existingMap.has(r.stopId)) neededStopIds.add(r.stopId);
          }
        }
        if (neededStopIds.size > 0) {
          const fetched = this.sqliteStore.getStopsByIds(cfg.id, Array.from(neededStopIds));
          if (fetched) {
            for (const [sid, meta] of fetched) existingMap.set(sid, meta);
            prefetchedStopsByFeed.set(cfg.id, existingMap);
          }
        }
      }
    }

    // Build all chosen options in PARALLEL; only option #0 performs fast (250ms) blocking network snapping
    const builtRaw = await Promise.all(chosen.map(async (c, i): Promise<TripOption | null> => {
      const snapThis = i === 0;
      const legs: TripLeg[] = [];
      const firstWalk = makeWalkLeg(
        from.lat,
        from.lon,
        from.name || 'Partenza',
        c.oHit.stop.lat,
        c.oHit.stop.lon,
        c.oHit.stop.stopName,
        c.walkStartAcc,
      );
      const startWalkMs = (firstWalk?.durationSec ?? 0) * 1000;
      if (firstWalk) {
        firstWalk.departureMs = c.oHit.timeMs - startWalkMs;
        firstWalk.arrivalMs = c.oHit.timeMs;
        legs.push(firstWalk);
      }

      if (c.isDirect) {
        const transitLeg = await buildTransitLeg(
          c.oHit,
          c.dHit.stop.lat,
          c.dHit.stop.lon,
          c.dHit.stop.stopName,
          c.dHit.stop.stopId,
          c.dHit.timeMs,
          c.dHit.scheduledMs,
          c.dHit.delaySec,
          c.boardingNote,
          snapThis,
        );
        legs.push(transitLeg);
      } else if (c.midBridge?.thirdRailBridge) {
        const rb = c.midBridge.thirdRailBridge;
        const [leg1, railLeg, leg3] = await Promise.all([
          buildTransitLeg(
            c.oHit,
            c.midBridge.firstAlightLat,
            c.midBridge.firstAlightLon,
            c.midBridge.firstAlightName,
            c.midBridge.firstAlightStopId,
            c.midBridge.firstAlightMs,
            c.midBridge.firstAlightScheduledMs,
            c.midBridge.firstAlightDelaySec,
            c.boardingNote,
            snapThis,
          ),
          buildTransitLeg(
            rb.railBoardHit,
            rb.railAlightLat,
            rb.railAlightLon,
            rb.railAlightName,
            rb.railAlightStopId,
            rb.railAlightMs,
            rb.railAlightScheduledMs,
            rb.railAlightDelaySec,
            undefined,
            snapThis,
          ),
          buildTransitLeg(
            c.midBridge.secondBoardHit,
            c.dHit.stop.lat,
            c.dHit.stop.lon,
            c.dHit.stop.stopName,
            c.dHit.stop.stopId,
            c.dHit.timeMs,
            c.dHit.scheduledMs,
            c.dHit.delaySec,
            undefined,
            snapThis,
          ),
        ]);
        legs.push(leg1);

        const walkToRail = makeWalkLeg(
          c.midBridge.firstAlightLat,
          c.midBridge.firstAlightLon,
          c.midBridge.firstAlightName,
          rb.railBoardHit.stop.lat,
          rb.railBoardHit.stop.lon,
          rb.railBoardHit.stop.stopName,
          rb.railEntryAcc,
        );
        if (walkToRail) {
          walkToRail.departureMs = c.midBridge.firstAlightMs;
          walkToRail.arrivalMs = c.midBridge.firstAlightMs + walkToRail.durationSec * 1000;
          legs.push(walkToRail);
        }
        legs.push(railLeg);

        const walkFromRail = makeWalkLeg(
          rb.railAlightLat,
          rb.railAlightLon,
          rb.railAlightName,
          c.midBridge.secondBoardHit.stop.lat,
          c.midBridge.secondBoardHit.stop.lon,
          c.midBridge.secondBoardHit.stop.stopName,
          rb.railExitAcc,
        );
        if (walkFromRail) {
          walkFromRail.departureMs = rb.railAlightMs;
          walkFromRail.arrivalMs = rb.railAlightMs + walkFromRail.durationSec * 1000;
          legs.push(walkFromRail);
        }
        legs.push(leg3);
      } else if (c.midBridge) {
        const [leg1, leg2] = await Promise.all([
          buildTransitLeg(
            c.oHit,
            c.midBridge.firstAlightLat,
            c.midBridge.firstAlightLon,
            c.midBridge.firstAlightName,
            c.midBridge.firstAlightStopId,
            c.midBridge.firstAlightMs,
            c.midBridge.firstAlightScheduledMs,
            c.midBridge.firstAlightDelaySec,
            c.boardingNote,
            snapThis,
          ),
          buildTransitLeg(
            c.midBridge.secondBoardHit,
            c.dHit.stop.lat,
            c.dHit.stop.lon,
            c.dHit.stop.stopName,
            c.dHit.stop.stopId,
            c.dHit.timeMs,
            c.dHit.scheduledMs,
            c.dHit.delaySec,
            undefined,
            snapThis,
          ),
        ]);
        legs.push(leg1);

        const midWalk = makeWalkLeg(
          c.midBridge.firstAlightLat,
          c.midBridge.firstAlightLon,
          c.midBridge.firstAlightName,
          c.midBridge.secondBoardHit.stop.lat,
          c.midBridge.secondBoardHit.stop.lon,
          c.midBridge.secondBoardHit.stop.stopName,
          c.midBridge.transferAcc,
        );
        if (midWalk) {
          midWalk.departureMs = c.midBridge.firstAlightMs;
          midWalk.arrivalMs = c.midBridge.firstAlightMs + midWalk.durationSec * 1000;
          legs.push(midWalk);
        }
        legs.push(leg2);
      }

      const lastWalk = makeWalkLeg(
        c.dHit.stop.lat,
        c.dHit.stop.lon,
        c.dHit.stop.stopName,
        to.lat,
        to.lon,
        to.name || 'Destinazione',
        c.walkEndAcc,
      );
      if (lastWalk) {
        lastWalk.departureMs = c.dHit.timeMs;
        lastWalk.arrivalMs = c.dHit.timeMs + lastWalk.durationSec * 1000;
        legs.push(lastWalk);
      }

      const depActualMs = legs[0]?.departureMs ?? c.oHit.timeMs;
      const arrActualMs = legs[legs.length - 1]?.arrivalMs ?? c.dHit.timeMs;
      const transitLegs = legs.filter((l) => l.mode === 'transit');
      const hasCorruptLeg = transitLegs.some(
        (l) =>
          typeof l.departureMs === 'number' &&
          typeof l.arrivalMs === 'number' &&
          l.arrivalMs <= l.departureMs + 25_000,
      );
      if (hasCorruptLeg || arrActualMs <= depActualMs + 30_000) {
        return null;
      }
      const totalDistM = legs.reduce((acc, l) => acc + l.distanceMeters, 0);
      const walkingDistM = legs
        .filter((l) => l.mode === 'walk')
        .reduce((acc, l) => acc + l.distanceMeters, 0);
      const hasRail = transitLegs.some((l) => l.vehicleType === 'train');
      const hasLive = transitLegs.some((l) => l.isLive);

      const lineSummary = transitLegs
        .map((l) => `${l.line || l.vehicleType || 'Mezzo'}`)
        .join(' → ');

      // Realistic Italian urban & rail fare estimate (Q3)
      const URBAN_FARES: Record<string, number> = {
        'torino-gtt': 1.9,
        'milano-atm': 2.2,
        'roma-atac': 1.5,
        'napoli-anm': 1.3,
        'bologna-tper': 1.5,
        'firenze-toscana': 1.7,
        'venezia-actv': 1.5,
      };
      const seenUrbanFeeds = new Set<string>();
      let estEur = 0;
      for (const leg of transitLegs) {
        const km = Math.max(0.5, leg.distanceMeters / 1000);
        if (leg.vehicleType === 'train') {
          const lineUpper = (leg.line || '').toUpperCase();
          if (/^(FR|FA|FB|ITALO|FRECCIA)/i.test(lineUpper)) {
            estEur += Math.min(95, Math.max(9.9, km * 0.17));
          } else if (/^(IC|ICN|EC|EN)/i.test(lineUpper)) {
            estEur += Math.min(60, Math.max(6.5, km * 0.12));
          } else {
            estEur += Math.min(45, Math.max(1.8, km * 0.092));
          }
        } else if (isIntercityCoachFeed(leg.source || '', this.feedsById.get(leg.source || ''))) {
          estEur += Math.min(65, Math.max(4.99, km * 0.068));
        } else {
          const feedKey = leg.source || '';
          if (!seenUrbanFeeds.has(feedKey)) {
            seenUrbanFeeds.add(feedKey);
            estEur += URBAN_FARES[feedKey] ?? 1.8;
          }
        }
      }
      estEur = Number(Math.max(1.3, estEur).toFixed(2));

      return {
        id: `transit-${i}-${transitLegs.map((l) => l.line).join('-')}`,
        modeSummary: hasRail && c.transfers > 0 ? 'multimodal' : hasRail ? 'train' : 'transit',
        title: c.isDirect
          ? `${lineSummary} (Diretto)`
          : `${lineSummary} (${c.transfers} ${c.transfers === 1 ? 'cambio' : 'cambi'})`,
        subtitle: `${c.oHit.stop.stopName} → ${c.dHit.stop.stopName}`,
        totalDurationSec: Math.max(60, Math.round((arrActualMs - depActualMs) / 1000)),
        totalDistanceMeters: totalDistM,
        walkingDistanceMeters: walkingDistM,
        transfers: c.transfers,
        departureMs: depActualMs,
        arrivalMs: arrActualMs,
        estimatedCostEur: estEur,
        co2Grams: Math.round((totalDistM / 1000) * (hasRail ? 28 : 42)),
        hasLiveData: hasLive,
        tags: [
          ...(c.transfers === 0 ? (['direct'] as const) : []),
          ...(hasLive ? (['live'] as const) : []),
        ],
        legs,
        coincidenceSummary: c.coincidenceSummary,
        warning:
          c.coincidenceSummary &&
          (c.coincidenceSummary.status === 'missed' ||
            c.coincidenceSummary.status === 'at_risk' ||
            c.coincidenceSummary.status === 'rescued')
            ? c.coincidenceSummary.headline
            : undefined,
      };
    }));
    const results: TripOption[] = builtRaw.filter((o): o is TripOption => o !== null);

    const dedupedResults: TripOption[] = [];
    const seenSigs = new Set<string>();
    for (const opt of results) {
      const transitLegs = opt.legs.filter((l) => l.mode === 'transit');
      const sig = `${transitLegs.map((l) => `${l.line || l.vehicleType}@${Math.round((l.departureMs ?? 0) / 60_000)}->${Math.round((l.arrivalMs ?? 0) / 60_000)}`).join('||')}__arr@${Math.round(opt.arrivalMs / 60_000)}`;
      if (seenSigs.has(sig)) continue;
      seenSigs.add(sig);
      dedupedResults.push(opt);
    }

    return dedupedResults;
  }

  /**
   * Returns all distinct direction polylines for a transit line (with overlay alias resolution).
   */
  async getLineShapes(
    feedId: string,
    line: string,
  ): Promise<Array<{ directionId?: number; headsign?: string; shape: Array<[number, number]> }>> {
    const resolvedFeedId = OVERLAY_FEED_ALIASES.get(feedId) ?? feedId;
    const cfg = this.feedsById.get(resolvedFeedId) ?? this.feedsById.get(feedId);
    if (!cfg) return [];

    if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) {
      const sqlShapes = this.sqliteStore.getLineShapes(cfg.id, line);
      if (sqlShapes && sqlShapes.length > 0) return sqlShapes;
    }

    const fallback = await this.getLineShape(cfg.id, line);
    return fallback.length >= 2 ? [{ directionId: 0, shape: fallback }] : [];
  }

  /**
   * Returns the static GTFS polyline shape for a given transit line (e.g. when filtering by line chip at a stop).
   */
  async getLineShape(feedId: string, line: string): Promise<Array<[number, number]>> {
    const resolvedFeedId = OVERLAY_FEED_ALIASES.get(feedId) ?? feedId;
    const cfg = this.feedsById.get(resolvedFeedId) ?? this.feedsById.get(feedId);
    if (!cfg) return [];

    if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(cfg.id, cfg.staticGtfsUrl)) {
      const sqlShape = this.sqliteStore.getLineShape(cfg.id, line);
      if (sqlShape && sqlShape.length >= 2) return sqlShape;
    }

    const idx = await this.loadStaticIndex(cfg);
    if (!idx) return [];

    const target = line.trim().toUpperCase();
    const strippedTarget = target.endsWith('U') && target.length > 1 ? target.slice(0, -1) : target;
    let matchedRouteId: string | undefined;

    for (const [rId, rMeta] of idx.routes) {
      const sn = rMeta.shortName.trim().toUpperCase();
      const ri = rId.trim().toUpperCase();
      if (sn === target || ri === target || sn === strippedTarget || ri === strippedTarget) {
        matchedRouteId = rId;
        break;
      }
    }

    const trip =
      (matchedRouteId
        ? idx.routeFallbackTrips.get(`${matchedRouteId}:0`) ||
          idx.routeFallbackTrips.get(`${matchedRouteId}:1`) ||
          idx.routeFallbackTrips.get(matchedRouteId)
        : undefined) ||
      idx.routeFallbackTrips.get(`sn:${target}:0`) ||
      idx.routeFallbackTrips.get(`sn:${target}:1`) ||
      idx.routeFallbackTrips.get(`sn:${target}`) ||
      idx.routeFallbackTrips.get(`sn:${strippedTarget}:0`) ||
      idx.routeFallbackTrips.get(`sn:${strippedTarget}`);

    if (trip?.shapeId) {
      const flat = idx.shapes.get(trip.shapeId);
      if (flat) {
        const shape: Array<[number, number]> = [];
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
        return shape;
      }
    }

    // Fallback: if static feed omits shapes.txt (e.g. Trenitalia), snap stops from a live trip update
    const tuFeed = await this.loadTripUpdates(cfg);
    if (tuFeed) {
      for (const entry of tuFeed.byTripId.values()) {
        const entryRoute = entry.routeId?.trim().toUpperCase();
        const matchesLine =
          (matchedRouteId && entry.routeId === matchedRouteId) ||
          entryRoute === target ||
          entryRoute === strippedTarget;
        if (!matchesLine || entry.stopUpdates.length < 2) continue;

        const pts: Array<{ lat: number; lon: number }> = [];
        for (const stu of entry.stopUpdates) {
          const sm = idx.stops.get(stu.stopId);
          if (sm) pts.push({ lat: sm.lat, lon: sm.lon });
        }
        if (pts.length >= 2) {
          return this.routeGeometry.snapStopsToNetwork(
            `${feedId}:line:${target}`,
            cfg.defaultType,
            pts,
          );
        }
      }
    }

    return [];
  }

  /**
   * Lists transit lines operating inside a geographic bounding box across all active feeds
   * (bus, tram, metro, rail, ferry/ship) for the unified All-Modes Timetable directory.
   */
  async getLinesInBounds(
    bbox: BoundingBox,
    limit = 90,
  ): Promise<LineSearchResult[]> {
    const feedIds = this.discoverFeedsForBBox(bbox);
    await Promise.all(
      feedIds.slice(0, 8).map((fid) => {
        const cfg = this.feedsById.get(fid);
        return cfg ? this.loadStaticIndex(cfg) : Promise.resolve(null);
      }),
    );

    const liveCounts = new Map<string, { count: number; lat: number; lon: number }>();
    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;
    const distSq = (lat: number, lon: number) => {
      const dLat = lat - centerLat;
      const dLon = (lon - centerLon) * 0.72;
      return dLat * dLat + dLon * dLon;
    };
    for (const v of this.store.queryBBox(
      {
        minLat: bbox.minLat - 0.12,
        maxLat: bbox.maxLat + 0.12,
        minLon: bbox.minLon - 0.16,
        maxLon: bbox.maxLon + 0.16,
      },
      ['train', 'metro', 'tram', 'bus', 'ship'],
      60_000,
    )) {
      if (v.type === 'aircraft') continue;
      const src = v.meta?.source || v.id.split(':')[0];
      const lk = (v.meta?.routeId || v.callsign || '').trim().toUpperCase();
      if (!src || !lk) continue;
      const k = `${src}|${lk}`;
      const cur = liveCounts.get(k);
      if (cur) {
        cur.count++;
        if (distSq(v.lat, v.lon) < distSq(cur.lat, cur.lon)) {
          cur.lat = v.lat;
          cur.lon = v.lon;
        }
      } else {
        liveCounts.set(k, { count: 1, lat: v.lat, lon: v.lon });
      }
    }

    const items: LineSearchResult[] = [];
    const seen = new Set<string>();
    const padLat = 0.04;
    const padLon = 0.06;

    for (const feedId of feedIds) {
      const cfg = this.feedsById.get(feedId);
      const idx = this.staticCache.get(feedId);
      if (!cfg || !idx) continue;

      for (const [routeId, rMeta] of idx.routes) {
        const rawLine = rMeta.shortName?.trim() || routeId;
        const classified = cfg.classify
          ? cfg.classify(rawLine, rMeta.longName || '', rMeta.routeType)
          : undefined;
        const lineLabel = classified?.cleanRoute || rawLine;
        const vType =
          classified?.type ??
          (rMeta.routeType === 1 || rMeta.routeType === 401 || rMeta.routeType === 402
            ? 'metro'
            : rMeta.routeType === 0
              ? 'tram'
              : rMeta.routeType === 2 ||
                  (rMeta.routeType !== undefined && rMeta.routeType >= 100 && rMeta.routeType < 200)
                ? 'train'
                : rMeta.routeType === 4
                  ? 'ship'
                  : cfg.defaultType);
        const dedupKey = `${feedId}|${lineLabel.toUpperCase()}`;
        if (seen.has(dedupKey)) continue;

        const liveInfo = liveCounts.get(dedupKey);
        let center: { lat: number; lon: number } | undefined = liveInfo
          ? { lat: liveInfo.lat, lon: liveInfo.lon }
          : undefined;

        if (!center) {
          const trip =
            idx.routeFallbackTrips.get(`${routeId}:0`) ||
            idx.routeFallbackTrips.get(`${routeId}:1`) ||
            idx.routeFallbackTrips.get(routeId);
          if (trip?.shapeId) {
            const flat = idx.shapes.get(trip.shapeId);
            if (flat && flat.length >= 2) {
              const midIdx = Math.floor(flat.length / 4) * 2;
              center = { lat: flat[midIdx], lon: flat[midIdx + 1] };
            }
          }
        }

        if (
          center &&
          (center.lat < bbox.minLat - padLat ||
            center.lat > bbox.maxLat + padLat ||
            center.lon < bbox.minLon - padLon ||
            center.lon > bbox.maxLon + padLon)
        ) {
          continue;
        }

        seen.add(dedupKey);
        items.push({
          feedId,
          city: cfg.city,
          operator: cfg.operator,
          routeId,
          line: lineLabel,
          longName: rMeta.longName || undefined,
          vehicleType: vType,
          liveCount: liveInfo?.count ?? 0,
          center,
        });
      }
    }

    // Include live-only overlay lines (e.g., synthetic metro feeds) if active
    for (const [k, info] of liveCounts) {
      if (seen.has(k)) continue;
      const [feedId, lineLabel] = k.split('|');
      const cfg = this.feedsById.get(feedId);
      if (!cfg) continue;
      seen.add(k);
      items.push({
        feedId,
        city: cfg.city,
        operator: cfg.operator,
        routeId: lineLabel,
        line: lineLabel,
        vehicleType: cfg.defaultType,
        liveCount: info.count,
        center: { lat: info.lat, lon: info.lon },
      });
    }

    items.sort((a, b) => {
      const aDist = a.center ? distSq(a.center.lat, a.center.lon) : 1;
      const bDist = b.center ? distSq(b.center.lat, b.center.lon) : 1;
      const aLocal = aDist <= 0.008 ? 1 : 0;
      const bLocal = bDist <= 0.008 ? 1 : 0;
      if (aLocal !== bLocal) return bLocal - aLocal;
      const aLive = a.liveCount > 0 ? 1 : 0;
      const bLive = b.liveCount > 0 ? 1 : 0;
      if (aLive !== bLive) return bLive - aLive;
      if (Math.abs(aDist - bDist) > 0.0004) return aDist - bDist;
      return b.liveCount - a.liveCount || a.line.localeCompare(b.line, 'it', { numeric: true });
    });
    return items.slice(0, limit);
  }

  /**
   * Builds a complete daily + real-time timetable for a given transit line across both directions,
   * supporting bus, tram, metro, train, and ferry/ship feeds.
   */
  async getLineTimetable(
    feedId: string,
    line: string,
    options?: {
      nowMs?: number;
      stopId?: string;
      stopName?: string;
      lat?: number;
      lon?: number;
    },
  ): Promise<LineTimetableResponse | null> {
    const cfg = this.feedsById.get(feedId);
    if (!cfg) return null;

    const now = options?.nowMs ?? Date.now();
    const [idx, tuFeed] = await Promise.all([
      this.loadStaticIndex(cfg),
      this.loadTripUpdates(cfg),
    ]);

    const targetUpper = line.trim().toUpperCase();
    const strippedUpper =
      targetUpper.endsWith('U') && targetUpper.length > 1
        ? targetUpper.slice(0, -1)
        : targetUpper;

    const matchingRouteIds = new Set<string>();
    let resolvedVehicleType: VehicleType = cfg.defaultType;
    let longName: string | undefined;

    if (idx) {
      for (const [rId, rMeta] of idx.routes) {
        const rawShort = rMeta.shortName?.trim() || rId;
        const classified = cfg.classify
          ? cfg.classify(rawShort, rMeta.longName || '', rMeta.routeType)
          : undefined;
        const cleanUpper = (classified?.cleanRoute || rawShort).trim().toUpperCase();
        const rIdUpper = rId.trim().toUpperCase();
        if (
          cleanUpper === targetUpper ||
          rawShort.trim().toUpperCase() === targetUpper ||
          rIdUpper === targetUpper ||
          cleanUpper === strippedUpper ||
          rIdUpper === strippedUpper
        ) {
          matchingRouteIds.add(rId);
          if (!longName && rMeta.longName) longName = rMeta.longName;
          resolvedVehicleType =
            classified?.type ??
            (rMeta.routeType === 1 || rMeta.routeType === 401 || rMeta.routeType === 402
              ? 'metro'
              : rMeta.routeType === 0
                ? 'tram'
                : rMeta.routeType === 2 ||
                    (rMeta.routeType !== undefined && rMeta.routeType >= 100 && rMeta.routeType < 200)
                  ? 'train'
                  : rMeta.routeType === 4
                    ? 'ship'
                    : cfg.defaultType);
        }
      }
    }

    // Collect live vehicles operating this line (zero-alloc iteration)
    const liveVehiclesByTrip = new Map<string, VehicleRecord>();
    const liveVehiclesForLine: VehicleRecord[] = [];
    this.store.forEachVehicle((v) => {
      if (v.type === 'aircraft') return;
      const src = v.meta?.source || v.id.split(':')[0];
      if (src !== feedId) return;
      const vLine = (v.meta?.routeId || v.callsign || '').trim().toUpperCase();
      const rawR = v.meta?.rawRouteId?.trim().toUpperCase();
      if (
        vLine === targetUpper ||
        vLine === strippedUpper ||
        (rawR && (matchingRouteIds.has(rawR) || rawR === targetUpper))
      ) {
        liveVehiclesForLine.push(v);
        if (v.meta?.tripId) liveVehiclesByTrip.set(v.meta.tripId, v);
        resolvedVehicleType = v.type;
      }
    });

    // Expand contextual stop filter across sibling platforms at the same station
    const filterStopIds = new Set<string>();
    let filterStopName: string | undefined = options?.stopName?.trim() || undefined;
    if (options?.stopId && idx) {
      filterStopIds.add(options.stopId);
      const exactStopMeta = idx.stops.get(options.stopId);
      if (exactStopMeta && !filterStopName) filterStopName = exactStopMeta.name;
      const refName = filterStopName ? normalizeStopName(filterStopName) : '';
      const refLat = options.lat ?? exactStopMeta?.lat;
      const refLon = options.lon ?? exactStopMeta?.lon;
      if (refLat !== undefined && refLon !== undefined) {
        const refBaseName = filterStopName ? normalizeBasePlaceName(filterStopName) : '';
        const baseStopId = RouteService.canonicalStationBaseId(options.stopId);
        for (const [candId, sm] of idx.stops) {
          if (filterStopIds.has(candId)) continue;
          if (Math.abs(sm.lat - refLat) > 0.005 || Math.abs(sm.lon - refLon) > 0.006) continue;
          const distM = haversineDistanceMeters(refLat, refLon, sm.lat, sm.lon);
          const sameName =
            (refName.length > 0 && normalizeStopName(sm.name) === refName) ||
            (refBaseName.length >= 3 && normalizeBasePlaceName(sm.name) === refBaseName);
          const sameBase =
            RouteService.canonicalStationBaseId(candId) === baseStopId && distM <= 450;
          if (sameBase || (sameName && distM <= 450)) {
            filterStopIds.add(candId);
          }
        }
      }
    }

    const dayInfo = getZonedDayInfo(idx?.agencyTimezone, now);
    const activeToday = idx
      ? getActiveServiceIdsWithFallback(idx, dayInfo.today, dayInfo.weekdayIdx)
      : null;

    // Collect trips passing through contextual filterStopIds from stopScheduleCache if populated
    const priorityStopTripIds = new Set<string>();
    for (const sid of filterStopIds) {
      const cached = this.stopScheduleCache.get(`${feedId}:${sid}`);
      if (cached) {
        for (const tid of cached.byTrip.keys()) priorityStopTripIds.add(tid);
      }
    }

    // Group active trips by direction_id & preserve headsign/shape diversity for balanced sampling
    type ActiveTripCandidate = {
      tripId: string;
      directionId: number;
      headsign: string;
      shapeId: string;
      priority: number;
    };
    const allCandidates: ActiveTripCandidate[] = [];
    if (idx && matchingRouteIds.size > 0) {
      const sqlTrips =
        this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl)
          ? this.sqliteStore.getTripsByRouteIds(feedId, matchingRouteIds)
          : null;
      const tripEntries = sqlTrips ?? idx.trips;
      for (const [tripId, tMeta] of tripEntries) {
        if (!matchingRouteIds.has(tMeta.routeId)) continue;
        if (activeToday && tMeta.serviceId && !activeToday.has(tMeta.serviceId)) continue;
        const directionId = Number.isFinite(tMeta.directionId) ? tMeta.directionId : 0;
        const prio = priorityStopTripIds.has(tripId)
          ? 0
          : liveVehiclesByTrip.has(tripId)
            ? 1
            : tuFeed?.byTripId.has(tripId)
              ? 2
              : 3;
        allCandidates.push({
          tripId,
          directionId,
          headsign: tMeta.headsign || '',
          shapeId: tMeta.shapeId || '',
          priority: prio,
        });
      }
    }

    // Balanced round-robin batch sampling across (directionId, headsign) branches so nationwide rail
    // or Y-branched suburban lines don't truncate to a single corridor
    const buckets = new Map<string, ActiveTripCandidate[]>();
    allCandidates.sort((a, b) => a.priority - b.priority);
    for (const cand of allCandidates) {
      const key = `${cand.directionId}|${normalizeStopName(cand.headsign) || cand.shapeId || 'default'}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(cand);
    }

    const batchTripIds = new Set<string>();
    const maxBatchTrips = 240;
    let cursor = 0;
    while (batchTripIds.size < maxBatchTrips) {
      let progressed = false;
      for (const list of buckets.values()) {
        if (cursor < list.length) {
          batchTripIds.add(list[cursor].tripId);
          progressed = true;
          if (batchTripIds.size >= maxBatchTrips) break;
        }
      }
      if (!progressed) break;
      cursor++;
    }

    const batchStopTimes =
      batchTripIds.size > 0
        ? await this.loadBatchTripStopTimes(cfg, batchTripIds)
        : new Map<string, StaticStopTimeEntry[]>();

    // Split trips into true origin->headsign branches so multi-route categories (e.g. RV, SFM)
    // keep per-corridor stop lists & shapes instead of merging Verona->Venezia with Torino->Ventimiglia
    const rawBranchMap = new Map<
      string,
      {
        directionId: number;
        headsign: string;
        originNorm: string;
        destNorm: string;
        trips: ActiveTripCandidate[];
      }
    >();
    for (const cand of allCandidates) {
      if (!batchTripIds.has(cand.tripId)) continue;
      const rows = batchStopTimes.get(cand.tripId);
      if (!rows || rows.length === 0) continue;

      let targetRowMatch: StaticStopTimeEntry | undefined;
      if (filterStopIds.size > 0) {
        targetRowMatch = rows.find((r) => filterStopIds.has(r.stopId));
        if (!targetRowMatch) continue;
      }

      const firstStopName = idx?.stops.get(rows[0].stopId)?.name || '';
      const lastStopName = idx?.stops.get(rows[rows.length - 1].stopId)?.name || '';
      const effHeadsign = cand.headsign || lastStopName || (cand.directionId === 0 ? 'Andata' : 'Ritorno');
      const originNorm = normalizeStopName(firstStopName);
      const destNorm = normalizeStopName(effHeadsign || lastStopName);
      const branchKey = `${cand.directionId}|${originNorm}|${destNorm}`;

      let entry = rawBranchMap.get(branchKey);
      if (!entry) {
        entry = {
          directionId: cand.directionId,
          headsign: effHeadsign,
          originNorm,
          destNorm,
          trips: [],
        };
        rawBranchMap.set(branchKey, entry);
      }
      entry.trips.push(cand);
    }

    const directions: LineTimetableDirection[] = [];
    let scheduleSource: LineTimetableResponse['scheduleSource'] = 'live_only';

    const sortedBranches = Array.from(rawBranchMap.values()).sort((a, b) => {
      if (b.trips.length !== a.trips.length) return b.trips.length - a.trips.length;
      return a.directionId - b.directionId;
    });

    for (const branch of sortedBranches.slice(0, 18)) {
      let templateRows: StaticStopTimeEntry[] = [];
      let bestShapeId = '';
      let bestHeadsign = branch.headsign;

      for (const t of branch.trips) {
        const rows = batchStopTimes.get(t.tripId);
        if (rows && rows.length > templateRows.length) {
          templateRows = rows;
          bestShapeId = t.shapeId || bestShapeId;
          bestHeadsign = t.headsign || bestHeadsign;
        }
        if (!bestHeadsign && t.headsign) bestHeadsign = t.headsign;
        if (!bestShapeId && t.shapeId) bestShapeId = t.shapeId;
      }

      if (templateRows.length === 0) continue;
      scheduleSource = 'gtfs_static_rt';

      const firstSec = templateRows[0]?.arrivalSec ?? 0;
      const stops: LineTimetableStop[] = [];
      const templateStopIdx = new Map<string, number>();

      for (const row of templateRows) {
        const sm = idx?.stops.get(row.stopId);
        if (!sm) continue;
        templateStopIdx.set(row.stopId, stops.length);
        const rawDelta =
          row.arrivalSec !== undefined && firstSec > 0
            ? Math.max(0, Math.round((row.arrivalSec - firstSec) / 60))
            : Math.round(stops.length * 1.5);
        stops.push({
          stopId: row.stopId,
          stopCode: sm.code,
          stopName: sm.name,
          lat: sm.lat,
          lon: sm.lon,
          offsetMin: rawDelta,
        });
      }

      if (stops.length === 0) continue;

      let shape: Array<[number, number]> = [];
      if (bestShapeId && idx) {
        const flat = idx.shapes.get(bestShapeId);
        if (flat && flat.length >= 4) {
          for (let i = 0; i < flat.length; i += 2) shape.push([flat[i], flat[i + 1]]);
        }
      }
      if (shape.length < 2) {
        shape = stops.map((s) => [s.lat, s.lon] as [number, number]);
      }

      const trips: LineTimetableTrip[] = [];
      for (const t of branch.trips) {
        const rows = batchStopTimes.get(t.tripId);
        if (!rows || rows.length === 0) continue;
        const firstDepSec = rows[0]?.arrivalSec;
        if (firstDepSec === undefined) continue;

        const depMs = dayInfo.midnightEpochMs + firstDepSec * 1000;
        const lastRow = rows[rows.length - 1];
        const schedArrMs =
          lastRow?.arrivalSec !== undefined
            ? dayInfo.midnightEpochMs + lastRow.arrivalSec * 1000
            : undefined;

        const tuEntry = tuFeed?.byTripId.get(t.tripId);
        const liveV = liveVehiclesByTrip.get(t.tripId);
        const stuByStop = tuEntry?.stopUpdates.length
          ? new Map(tuEntry.stopUpdates.map((u) => [u.stopId, u]))
          : null;
        const firstStu = stuByStop?.get(rows[0].stopId);
        const delaySec = firstStu?.delaySec ?? tuEntry?.delaySec;
        const rtDepMs =
          firstStu?.arrivalTimeMs ??
          (typeof delaySec === 'number' ? depMs + delaySec * 1000 : depMs);
        const rtArrMs =
          schedArrMs !== undefined && typeof delaySec === 'number'
            ? schedArrMs + delaySec * 1000
            : schedArrMs;

        const stopEpochMs: Array<number | null> = new Array(stops.length).fill(null);
        let targetStopSchedMs: number | undefined;
        let targetStopMs: number | undefined;
        let targetDelaySec: number | undefined;

        for (const r of rows) {
          const sPos = templateStopIdx.get(r.stopId);
          const stuMatch = stuByStop?.get(r.stopId);
          const sBaseMs =
            r.arrivalSec !== undefined ? dayInfo.midnightEpochMs + r.arrivalSec * 1000 : undefined;
          const sDelay = stuMatch?.delaySec ?? delaySec;
          const sRealMs =
            stuMatch?.arrivalTimeMs ??
            (sBaseMs !== undefined && typeof sDelay === 'number'
              ? sBaseMs + sDelay * 1000
              : sBaseMs);

          if (sPos !== undefined && sRealMs !== undefined) {
            stopEpochMs[sPos] = sRealMs;
          }
          if (filterStopIds.has(r.stopId) && sRealMs !== undefined && targetStopMs === undefined) {
            targetStopSchedMs = sBaseMs;
            targetStopMs = sRealMs;
            targetDelaySec = sDelay;
          }
        }

        const isCancelled = Boolean(tuEntry?.isCancelled);
        const effectiveTimeForPassed = targetStopMs ?? rtArrMs ?? rtDepMs + 10 * 60_000;
        const originName = idx?.stops.get(rows[0].stopId)?.name || stops[0]?.stopName;
        const finalDestName =
          t.headsign ||
          idx?.stops.get(lastRow.stopId)?.name ||
          bestHeadsign ||
          stops[stops.length - 1]?.stopName ||
          line;

        trips.push({
          tripId: t.tripId,
          vehicleId: liveV?.id,
          originName,
          headsign: finalDestName,
          departureSec: firstDepSec,
          departureMs: depMs,
          realTimeDepartureMs: rtDepMs,
          arrivalMs: rtArrMs,
          targetStopMs,
          targetStopSchedMs,
          delaySec: targetDelaySec ?? delaySec,
          isLive: Boolean(liveV || tuEntry),
          isCancelled,
          isPassed: effectiveTimeForPassed < now - 60_000,
          stopEpochMs,
        });
      }

      trips.sort(
        (a, b) =>
          (a.targetStopMs ?? a.realTimeDepartureMs) - (b.targetStopMs ?? b.realTimeDepartureMs),
      );
      const displayHeadsign =
        bestHeadsign ||
        stops[stops.length - 1]?.stopName ||
        (branch.directionId === 0 ? 'Andata' : 'Ritorno');

      directions.push({
        directionId: branch.directionId,
        headsign: displayHeadsign,
        shape,
        stops,
        trips,
      });
    }

    // Overlay fallback for metro scheduledStopProviders or pure live trips when static stop_times has no trips
    if (directions.length === 0 && (this.scheduledStopProviders.has(feedId) || tuFeed || liveVehiclesForLine.length > 0)) {
      const schedProvider = this.scheduledStopProviders.get(feedId);
      const fallbackStops: LineTimetableStop[] = [];
      const fallbackTrips: LineTimetableTrip[] = [];

      if (schedProvider && idx) {
        const candidateStopIds = filterStopIds.size > 0
          ? Array.from(filterStopIds)
          : idx.metroStopIds
            ? Array.from(idx.metroStopIds)
            : Array.from(idx.stops.keys()).slice(0, 30);
        const firstStopId = candidateStopIds[0];
        if (firstStopId) {
          for (const sid of (idx.metroStopIds ? Array.from(idx.metroStopIds) : Array.from(idx.stops.keys())).slice(0, 28)) {
            const sm = idx.stops.get(sid);
            if (!sm) continue;
            fallbackStops.push({
              stopId: sid,
              stopCode: sm.code,
              stopName: sm.name,
              lat: sm.lat,
              lon: sm.lon,
              offsetMin: fallbackStops.length * 2,
            });
          }
          const rows = schedProvider(firstStopId, feedId, now).filter(
            (a) => a.line.trim().toUpperCase() === targetUpper,
          );
          for (const a of rows.slice(0, 40)) {
            const tMs = a.realTimeMs ?? a.scheduledTimeMs ?? now;
            fallbackTrips.push({
              tripId: a.tripId || `${feedId}:${targetUpper}:${tMs}`,
              vehicleId: a.vehicleId,
              originName: idx.stops.get(firstStopId)?.name,
              headsign: a.destination || line,
              departureSec: Math.round((tMs - dayInfo.midnightEpochMs) / 1000),
              departureMs: a.scheduledTimeMs ?? tMs,
              realTimeDepartureMs: tMs,
              targetStopMs: filterStopIds.size > 0 ? tMs : undefined,
              targetStopSchedMs: filterStopIds.size > 0 ? (a.scheduledTimeMs ?? tMs) : undefined,
              delaySec: a.delaySec,
              isLive: Boolean(a.isLive),
              isCancelled: a.isCancelled,
              isPassed: Boolean(a.isPassed),
              platformLabel: a.platformLabel,
              stopEpochMs: fallbackStops.map((_, idxS) => tMs + idxS * 120_000),
            });
          }
          if (fallbackTrips.length > 0) scheduleSource = 'scheduled_overlay';
        }
      }

      if (fallbackTrips.length > 0 || liveVehiclesForLine.length > 0) {
        if (fallbackTrips.length === 0) {
          for (const v of liveVehiclesForLine) {
            fallbackTrips.push({
              tripId: v.meta?.tripId || v.id,
              vehicleId: v.id,
              originName: v.meta?.origin,
              headsign: v.meta?.destination || v.callsign || line,
              departureSec: Math.round((v.updatedAt - dayInfo.midnightEpochMs) / 1000),
              departureMs: v.updatedAt,
              realTimeDepartureMs: v.updatedAt,
              isLive: true,
              isPassed: false,
              stopEpochMs: [],
            });
          }
        }
        directions.push({
          directionId: 0,
          headsign: fallbackTrips[0]?.headsign || line,
          shape: await this.getLineShape(feedId, line),
          stops: fallbackStops,
          trips: fallbackTrips.sort((a, b) => a.realTimeDepartureMs - b.realTimeDepartureMs),
        });
      }
    }

    if (directions.length === 0) return null;

    return {
      feedId,
      line,
      longName,
      operator: cfg.operator,
      city: cfg.city,
      vehicleType: resolvedVehicleType,
      liveVehiclesCount: liveVehiclesForLine.length,
      scheduleSource,
      filterStopName,
      directions,
    };
  }

  async getStopArrivals(
    stopId: string,
    options?: {
      feedId?: string;
      lat?: number;
      lon?: number;
      name?: string;
      includeSiblings?: boolean;
    },
  ): Promise<StopArrivalsResponse> {
    const incKey =
      options?.includeSiblings === undefined ? 'a' : options.includeSiblings ? '1' : '0';
    const latKey = options?.lat !== undefined ? options.lat.toFixed(3) : '';
    const lonKey = options?.lon !== undefined ? options.lon.toFixed(3) : '';
    const cacheKey = !process.env.VITEST
      ? `${stopId}|${options?.feedId ?? ''}|${incKey}|${latKey}|${lonKey}`
      : null;
    if (cacheKey) {
      const cached = this.stopArrivalsResponseCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return cached.data;
      }
      const inFlight = this.inFlightStopArrivals.get(cacheKey);
      if (inFlight) return inFlight;
    }

    const run = (async () => {
      try {
        const result = await this.computeStopArrivals(stopId, options);
        if (cacheKey && result.arrivals.length > 0) {
          setBoundedLru(
            this.stopArrivalsResponseCache,
            cacheKey,
            { data: result, expiresAt: Date.now() + STOP_ARRIVALS_CACHE_TTL_MS },
            80,
          );
        }
        return result;
      } finally {
        if (cacheKey) this.inFlightStopArrivals.delete(cacheKey);
      }
    })();

    if (cacheKey) {
      this.inFlightStopArrivals.set(cacheKey, run);
    }
    return run;
  }

  private async computeStopArrivals(
    stopId: string,
    options?: {
      feedId?: string;
      lat?: number;
      lon?: number;
      name?: string;
      includeSiblings?: boolean;
    },
  ): Promise<StopArrivalsResponse> {
    const now = Date.now();
    const candidateVehicles =
      options?.lat !== undefined && options?.lon !== undefined
        ? this.store.queryBBox(
            {
              minLat: options.lat - 0.95,
              maxLat: options.lat + 0.95,
              minLon: options.lon - 1.25,
              maxLon: options.lon + 1.25,
            },
            ['bus', 'tram', 'metro', 'train', 'ship'],
            3000,
          )
        : [];

    const feedIds = new Set<string>();
    const requestedFeedId = options?.feedId
      ? OVERLAY_FEED_ALIASES.get(options.feedId) ?? options.feedId
      : undefined;
    const hasKnownRequestedFeed = Boolean(requestedFeedId && this.feedsById.has(requestedFeedId));
    if (hasKnownRequestedFeed && requestedFeedId) {
      feedIds.add(requestedFeedId);
    }

    const requestedFeedCfg = requestedFeedId ? this.feedsById.get(requestedFeedId) : undefined;
    const isTrainOnlyQuery =
      requestedFeedCfg?.defaultType === 'train' || /:(station|platform:|p:)/i.test(stopId);

    // Only fan out to neighboring/regional feeds when caller didn't specify a local feed,
    // requested a train station, or explicitly asked to merge sibling feeds.
    const needsDiscovery =
      !hasKnownRequestedFeed || isTrainOnlyQuery || options?.includeSiblings === true;
    if (needsDiscovery) {
      if (options?.lat !== undefined && options?.lon !== undefined) {
        for (const fid of this.discoverFeedsForBBox({
          minLat: options.lat - 0.02,
          maxLat: options.lat + 0.02,
          minLon: options.lon - 0.02,
          maxLon: options.lon + 0.02,
        })) {
          feedIds.add(fid);
        }
        // Only treat very close vehicles (~2.5 km) as stop-feed hints, never ~200 km corridor traffic
        for (const v of candidateVehicles) {
          if (
            Math.abs(v.lat - options.lat) > 0.025 ||
            Math.abs(v.lon - options.lon) > 0.025
          ) {
            continue;
          }
          const src = v.meta?.source || v.id.split(':')[0];
          if (this.feedsById.has(src)) {
            feedIds.add(src);
          }
        }
      }
    }

    const vehiclesByTrip = new Map<string, VehicleRecord>();
    for (const v of candidateVehicles) {
      if (v.meta?.tripId) vehiclesByTrip.set(v.meta.tripId, v);
    }

    let resolvedName = options?.name?.trim() || '';
    let resolvedCode: string | undefined;
    let resolvedDesc: string | undefined;
    let resolvedFeedId = requestedFeedId;
    let resolvedLat = options?.lat;
    let resolvedLon = options?.lon;
    let resolvedParentStation: string | undefined;
    const baseStopId = RouteService.canonicalStationBaseId(stopId);

    const activeFeedIds = Array.from(feedIds).filter((fid) => {
      const cfg = this.feedsById.get(fid);
      if (!cfg) return false;
      if (isTrainOnlyQuery && cfg.defaultType !== 'train') return false;
      return true;
    });

    const nearCenter =
      options?.lat !== undefined && options?.lon !== undefined
        ? { lat: options.lat, lon: options.lon }
        : undefined;

    const loadedPairs = await Promise.all(
      activeFeedIds.map(async (feedId) => {
        const cfg = this.feedsById.get(feedId)!;
        let lazyView: CompactGtfsIndex | null = null;
        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedId, cfg.staticGtfsUrl)) {
          lazyView = this.sqliteStore.createLazyIndexView(feedId, cfg.staticGtfsUrl, nearCenter);
          const overrides = lazyView ? this.stopTypeOverrides.get(feedId) : undefined;
          if (lazyView && overrides) {
            const metroIds = lazyView.metroStopIds ?? new Set<string>();
            for (const [sid, vType] of overrides) {
              if (vType === 'metro') metroIds.add(sid);
            }
            if (metroIds.size > 0) lazyView.metroStopIds = metroIds;
          }
        }
        const [staticIdx, tuFeed] = await Promise.all([
          lazyView
            ? Promise.resolve(lazyView)
            : this.staticCache.has(feedId)
              ? this.loadStaticIndex(cfg)
              : raceWithTimeout(this.loadStaticIndex(cfg), 3_500, null),
          raceWithTimeout(
            this.loadTripUpdates(cfg),
            1_500,
            this.tripUpdatesCache.get(feedId) ?? null,
          ),
        ]);
        return { feedId, cfg, staticIdx, tuFeed };
      }),
    );

    const loadedFeeds: Array<{
      feedId: string;
      cfg: TransitFeedConfig;
      staticIdx: CompactGtfsIndex | null;
      tuFeed: CachedTripUpdatesFeed | null;
    }> = [];

    for (const item of loadedPairs) {
      const { feedId, staticIdx } = item;
      loadedFeeds.push(item);

      const staticStop = staticIdx?.stops.get(stopId) ?? staticIdx?.stops.get(baseStopId);
      if (staticStop) {
        if (!resolvedName) resolvedName = staticStop.name;
        if (!resolvedCode) resolvedCode = staticStop.code;
        if (!resolvedDesc) resolvedDesc = staticStop.desc;
        if (!resolvedFeedId) resolvedFeedId = feedId;
        if (resolvedLat === undefined) resolvedLat = staticStop.lat;
        if (resolvedLon === undefined) resolvedLon = staticStop.lon;
        if (!resolvedParentStation && staticStop.parentStation) {
          resolvedParentStation = staticStop.parentStation;
        }
      }
    }

    // Fallback: if caller omitted lat/lon, query corridor around the static stop coordinates
    if (candidateVehicles.length === 0 && resolvedLat !== undefined && resolvedLon !== undefined) {
      const fallbackVehicles = this.store.queryBBox(
        {
          minLat: resolvedLat - 0.95,
          maxLat: resolvedLat + 0.95,
          minLon: resolvedLon - 1.25,
          maxLon: resolvedLon + 1.25,
        },
        ['bus', 'tram', 'metro', 'train', 'ship'],
        3000,
      );
      for (const v of fallbackVehicles) {
        candidateVehicles.push(v);
        if (v.meta?.tripId) vehiclesByTrip.set(v.meta.tripId, v);
      }
    }

    const loadedFeedIdSet = new Set(loadedFeeds.map((f) => f.feedId));
    const schedProviderCoveredStops = new Set<string>();

    // Helper that collects arrivals + direction summary for any given single pole (targetStopId)
    const collectForPole = (
      targetStopId: string,
      targetStopCode?: string,
    ): {
      arrivals: StopArrivalInfo[];
      directionLabel?: string;
      headsigns: string[];
      lines: string[];
    } => {
      const poleArrivals: StopArrivalInfo[] = [];
      const seenKeys = new Set<string>();
      const bearings: number[] = [];
      const headsignSet = new Set<string>();
      const lineSet = new Set<string>();

      for (const { feedId, cfg, staticIdx, tuFeed } of loadedFeeds) {
        const originStop = staticIdx?.stops.get(targetStopId);
        const stopMatches = tuFeed?.byStopId.get(targetStopId) ?? [];

        for (const { entry, stopIdx } of stopMatches) {
          const match = entry.stopUpdates[stopIdx];
          if (match.isSkipped) continue;
          const tripId = entry.tripId || '';
          const liveVehicle = tripId ? vehiclesByTrip.get(tripId) : undefined;
          const dedupeKey = liveVehicle ? liveVehicle.id : `${feedId}:${tripId || poleArrivals.length}`;
          if (seenKeys.has(dedupeKey)) continue;
          seenKeys.add(dedupeKey);

          const tripMeta = tripId ? staticIdx?.trips.get(tripId) : undefined;
          const rawRId = entry.routeId || tripMeta?.routeId || liveVehicle?.meta?.rawRouteId || '';
          const routeMeta = rawRId ? staticIdx?.routes.get(rawRId) : undefined;

          const classified = cfg.classify
            ? cfg.classify(routeMeta?.shortName || rawRId, '')
            : undefined;
          const isMetroRoute =
            routeMeta?.routeType === 1 || routeMeta?.routeType === 401 || routeMeta?.routeType === 402;
          const resolvedStopType = this.resolveStopVehicleType(
            feedId,
            targetStopId,
            originStop?.name || '',
            cfg,
            staticIdx,
          );
          const vehicleType =
            liveVehicle?.type ??
            (isMetroRoute ? 'metro' : classified?.type) ??
            resolvedStopType ??
            cfg.defaultType;
          const fallbackTypeLabel =
            vehicleType === 'train'
              ? 'TRENO'
              : vehicleType === 'metro'
                ? 'M'
                : vehicleType === 'tram'
                  ? 'TRAM'
                  : 'BUS';
          let line =
            classified?.cleanRoute ||
            routeMeta?.shortName ||
            liveVehicle?.meta?.routeId ||
            rawRId ||
            liveVehicle?.callsign ||
            fallbackTypeLabel;

          if (feedId === 'fr-sncf' && targetStopId.startsWith('StopPoint:OCE')) {
            if (/OCEOUIGO/i.test(targetStopId)) line = 'OUIGO';
            else if (/OCETGV\s*INOUI/i.test(targetStopId)) line = 'TGV';
            else if (/OCELyria/i.test(targetStopId)) line = 'Lyria';
            else if (/OCEICE/i.test(targetStopId)) line = 'ICE';
            else if (/OCEINTERCITES\s+de\s+nuit/i.test(targetStopId)) line = 'ICN';
            else if (/OCEINTERCITES/i.test(targetStopId)) line = 'IC';
            else if (/OCETrain/i.test(targetStopId) && (!line || line === '?' || line.length > 5)) {
              line = 'TER';
            }
          } else if (feedId === 'fr-trenitalia' && /^\d{3,5}$/.test(rawRId)) {
            line = `FR ${rawRId}`;
          }

          lineSet.add(line);

          // Infer travel bearing from this stop -> next stop in StopTimeUpdates
          if (originStop && stopIdx + 1 < entry.stopUpdates.length) {
            const nextStopMeta = staticIdx?.stops.get(entry.stopUpdates[stopIdx + 1].stopId);
            if (nextStopMeta) {
              const d = haversineDistanceMeters(
                originStop.lat,
                originStop.lon,
                nextStopMeta.lat,
                nextStopMeta.lon,
              );
              if (d > 15) {
                bearings.push(
                  computeBearingDegrees(
                    originStop.lat,
                    originStop.lon,
                    nextStopMeta.lat,
                    nextStopMeta.lon,
                  ),
                );
              }
            }
          }

          let dest = tripMeta?.headsign?.trim() || '';
          if ((!dest || /^\d{3,6}$/.test(dest)) && entry.stopUpdates.length > 0) {
            const lastId = entry.stopUpdates[entry.stopUpdates.length - 1].stopId;
            dest = staticIdx?.stops.get(lastId)?.name || dest;
          }
          if (!dest && routeMeta?.longName) {
            dest = routeMeta.longName;
          }
          if (dest) headsignSet.add(dest);

          const realTimeMs = match.arrivalTimeMs;
          const effectiveDelay = match.delaySec ?? entry.delaySec;
          const offsetMs = typeof effectiveDelay === 'number' ? effectiveDelay * 1000 : 0;
          const scheduledTimeMs =
            realTimeMs !== undefined ? realTimeMs - offsetMs : undefined;

          // Discard stale RT trip updates from yesterday or prior to today's service window
          const effArrMs = realTimeMs ?? scheduledTimeMs;
          const todayMidnightApprox = new Date(now).setHours(0, 0, 0, 0);
          if (effArrMs !== undefined && effArrMs < todayMidnightApprox - 4 * 3600_000) {
            continue;
          }

          const isAncient = effArrMs !== undefined && effArrMs < now - 15 * 60_000;
          const enRouteBeforeStop =
            !isAncient &&
            liveVehicle?.meta?.stopSequence !== undefined &&
            match.sequence !== undefined &&
            liveVehicle.meta.stopSequence <= match.sequence;

          const isLastTuStop =
            entry.stopUpdates.length >= 2 && stopIdx === entry.stopUpdates.length - 1;
          const originName =
            isLastTuStop && entry.stopUpdates[0]?.stopId
              ? staticIdx?.stops.get(entry.stopUpdates[0].stopId)?.name
              : undefined;

          poleArrivals.push({
            tripId: tripId || undefined,
            vehicleId: liveVehicle?.id,
            vehicleType,
            line,
            operator: liveVehicle?.meta?.operator || cfg.operator,
            source: liveVehicle?.meta?.source || feedId,
            destination: dest || undefined,
            origin: originName || undefined,
            movement: entry.stopUpdates.length >= 2 ? (isLastTuStop ? 'arrival' : 'departure') : undefined,
            stopId: targetStopId,
            stopCode: targetStopCode,
            scheduledTimeMs,
            realTimeMs: realTimeMs ?? scheduledTimeMs,
            delaySec: effectiveDelay,
            isCancelled: entry.isCancelled || undefined,
            isLive: Boolean(liveVehicle || realTimeMs !== undefined || effectiveDelay !== undefined),
            isPassed: enRouteBeforeStop
              ? false
              : effArrMs !== undefined
                ? effArrMs < now - 90_000
                : false,
          });
        }

        // Also check live vehicles currently reporting this exact stopId
        for (const v of candidateVehicles) {
          if (v.meta?.stopId !== targetStopId) continue;
          const vSrc = v.meta?.source || v.id.split(':')[0];
          if (vSrc !== feedId && loadedFeedIdSet.has(vSrc)) continue;
          if (seenKeys.has(v.id)) continue;
          seenKeys.add(v.id);
          const tripMeta = v.meta?.tripId ? staticIdx?.trips.get(v.meta.tripId) : undefined;
          const routeMeta = v.meta?.rawRouteId ? staticIdx?.routes.get(v.meta.rawRouteId) : undefined;
          const line = v.meta?.routeId || routeMeta?.shortName || v.callsign;
          lineSet.add(line);
          const dest = tripMeta?.headsign?.trim() || routeMeta?.longName || undefined;
          if (dest) headsignSet.add(dest);
          if (v.speed > 0.5) bearings.push(v.heading);

          poleArrivals.push({
            tripId: v.meta?.tripId,
            vehicleId: v.id,
            vehicleType: v.type,
            line,
            operator: v.meta?.operator || cfg.operator,
            source: v.meta?.source || feedId,
            destination: dest,
            stopId: targetStopId,
            stopCode: targetStopCode,
            isLive: true,
            isPassed: false,
          });
        }

        // Merge scheduled arrivals (e.g. Metro Torino M1, Milano ATM M1-M5, Roma Metro) when RT times are absent
        const schedProvider = this.scheduledStopProviders.get(feedId);
        if (schedProvider) {
          const scheduled = schedProvider(targetStopId, feedId, now);
          if (scheduled.length > 0) {
            schedProviderCoveredStops.add(`${feedId}:${targetStopId}`);
          }
          for (const sa of scheduled) {
            const key = sa.tripId ? `trip:${sa.tripId}` : `${sa.line}:${sa.scheduledTimeMs}`;
            if (seenKeys.has(key)) continue;
            seenKeys.add(key);
            lineSet.add(sa.line);
            if (sa.destination) headsignSet.add(sa.destination);
            poleArrivals.push(sa);
          }
          const upcomingScheduledCount = scheduled.filter((sa) => !sa.isPassed).length;
          const tzDayInfo = getZonedDayInfo(staticIdx?.agencyTimezone, now);
          const localElapsedMs = now - tzDayInfo.midnightEpochMs;
          if (
            (localElapsedMs >= 20 * 3600_000 && upcomingScheduledCount < 10) ||
            (localElapsedMs >= 16 * 3600_000 && upcomingScheduledCount === 0)
          ) {
            const tomorrowAnchorMs = tzDayInfo.tomorrowMidnightEpochMs + 6 * 3600_000;
            const tomorrowScheduled = schedProvider(targetStopId, feedId, tomorrowAnchorMs);
            let addedTomorrow = 0;
            for (const sa of tomorrowScheduled) {
              const ms = sa.scheduledTimeMs ?? sa.realTimeMs ?? 0;
              if (ms <= Math.max(now, tzDayInfo.tomorrowMidnightEpochMs)) continue;
              const key = sa.tripId
                ? `trip:${sa.tripId}:next:${ms}`
                : `${sa.line}:${ms}:next`;
              if (seenKeys.has(key)) continue;
              seenKeys.add(key);
              lineSet.add(sa.line);
              if (sa.destination) headsignSet.add(sa.destination);
              poleArrivals.push({ ...sa, isPassed: false, isLive: false });
              addedTomorrow++;
              if (addedTomorrow >= 60) break;
            }
          }
        }
      }

      // Circular mean of bearings for accurate compass direction label
      let directionLabel: string | undefined;
      if (bearings.length > 0) {
        let sumSin = 0;
        let sumCos = 0;
        for (const b of bearings) {
          sumSin += Math.sin(b * DEG_TO_RAD);
          sumCos += Math.cos(b * DEG_TO_RAD);
        }
        const avgDeg = Math.atan2(sumSin, sumCos) * RAD_TO_DEG;
        directionLabel = bearingToItalianLabel(avgDeg);
      }

      return {
        arrivals: poleArrivals,
        directionLabel,
        headsigns: Array.from(headsignSet).slice(0, 3),
        lines: Array.from(lineSet),
      };
    };

    const primaryData = collectForPole(stopId, resolvedCode);
    const primaryAliasIds = [baseStopId, resolvedParentStation].filter(
      (id): id is string => Boolean(id && id !== stopId),
    );
    const primarySeenKeys = new Set<string>(
      primaryData.arrivals.map(
        (a) => `${a.vehicleId ?? a.tripId ?? ''}|${a.line}|${a.scheduledTimeMs ?? a.realTimeMs ?? ''}`,
      ),
    );
    for (const aliasId of primaryAliasIds) {
      const aliasData = collectForPole(aliasId, resolvedCode);
      for (const l of aliasData.lines) {
        if (!primaryData.lines.includes(l)) primaryData.lines.push(l);
      }
      for (const h of aliasData.headsigns) {
        if (!primaryData.headsigns.includes(h)) primaryData.headsigns.push(h);
      }
      if (!primaryData.directionLabel && aliasData.directionLabel) {
        primaryData.directionLabel = aliasData.directionLabel;
      }
      for (const a of aliasData.arrivals) {
        const k = `${a.vehicleId ?? a.tripId ?? ''}|${a.line}|${a.scheduledTimeMs ?? a.realTimeMs ?? ''}`;
        if (!primarySeenKeys.has(k)) {
          primarySeenKeys.add(k);
          primaryData.arrivals.push(a);
        }
      }
    }

    const primaryFeedCfg = resolvedFeedId ? this.feedsById.get(resolvedFeedId) : undefined;
    const primaryStaticIdx = resolvedFeedId
      ? loadedFeeds.find((f) => f.feedId === resolvedFeedId)?.staticIdx
      : undefined;
    const primaryStopType =
      primaryFeedCfg && resolvedFeedId
        ? this.resolveStopVehicleType(resolvedFeedId, stopId, resolvedName, primaryFeedCfg, primaryStaticIdx)
        : undefined;
    const isMetroStop = primaryStopType === 'metro';
    const isTrainStation =
      !isMetroStop &&
      (primaryStopType === 'train' ||
        primaryFeedCfg?.defaultType === 'train' ||
        /:(station|platform:|p:)/i.test(stopId) ||
        resolvedFeedId === 'italia-trenitalia' ||
        resolvedFeedId === 'italia-italo' ||
        resolvedFeedId === 'fr-sncf' ||
        resolvedFeedId === 'fr-trenitalia' ||
        resolvedFeedId === 'de-db-fv' ||
        resolvedFeedId === 'es-renfe' ||
        resolvedFeedId === 'be-sncb' ||
        resolvedFeedId === 'eu-eurostar' ||
        /train|rail|ferrovie|stazione|rfi/i.test(resolvedFeedId ?? '') ||
        /^(?:STAZIONE\s+|STAZ\.\s+|TORINO\s+PORTA|MILANO\s+CENTRALE|ROMA\s+TERMINI|FIRENZE\s+S\.M)/i.test(resolvedName.trim()));

    // Discover twin / opposite-direction stops with strict mode isolation:
    // surface bus/tram stops never absorb nearby metro/train platforms (~50-80m away).
    const siblingStops: SiblingStopInfo[] = [];
    const siblingPoleData = new Map<string, ReturnType<typeof collectForPole>>();
    const seenSiblingKeys = new Set<string>([
      `${resolvedFeedId ?? ''}:${stopId}`,
      ...primaryAliasIds.map((aid) => `${resolvedFeedId ?? ''}:${aid}`),
    ]);
    if (resolvedLat !== undefined && resolvedLon !== undefined) {
      const normPrimary = normalizeStopName(resolvedName);
      const normMetroPrimary = isMetroStop ? normalizeMetroBaseName(resolvedName) : normPrimary;
      const degLat = isTrainStation ? 0.0045 : 0.0022;
      const degLon = isTrainStation ? 0.006 : 0.003;

      for (const { feedId, cfg, staticIdx } of loadedFeeds) {
        if (!staticIdx) continue;
        for (const [candId, meta] of staticIdx.stops) {
          const sibKey = `${feedId}:${candId}`;
          if (seenSiblingKeys.has(sibKey)) continue;
          // Fast degree pre-filter
          if (
            Math.abs(meta.lat - resolvedLat) > degLat ||
            Math.abs(meta.lon - resolvedLon) > degLon
          ) {
            continue;
          }
          const sibType = this.resolveStopVehicleType(feedId, candId, meta.name, cfg, staticIdx);
          if (isTrainStation && sibType !== 'train') {
            continue;
          }
          if (isMetroStop && sibType !== 'metro') {
            continue;
          }
          if (!isTrainStation && !isMetroStop && (sibType === 'metro' || sibType === 'train')) {
            continue;
          }
          const distM = haversineDistanceMeters(resolvedLat, resolvedLon, meta.lat, meta.lon);
          const sameName = normPrimary.length > 0 && normalizeStopName(meta.name) === normPrimary;
          const sameMetroName =
            isMetroStop &&
            normMetroPrimary.length > 0 &&
            normalizeMetroBaseName(meta.name) === normMetroPrimary;
          const isDirectChild =
            isTrainStation &&
            sibType === 'train' &&
            Boolean(meta.parentStation) &&
            (meta.parentStation === stopId ||
              meta.parentStation === baseStopId ||
              meta.parentStation === resolvedParentStation);
          const sameBase =
            RouteService.canonicalStationBaseId(candId) === baseStopId && distM <= 450;
          const crossFeedTrain = isTrainStation && sibType === 'train' && feedId !== resolvedFeedId && distM <= 160;
          const matchedTrainRadius = isTrainStation && sibType === 'train' && sameName && distM <= 380;
          const matchedMetroRadius = isMetroStop && sibType === 'metro' && (sameName || sameMetroName) && distM <= 160;

          if (
            isDirectChild ||
            sameBase ||
            crossFeedTrain ||
            matchedTrainRadius ||
            matchedMetroRadius ||
            distM <= 80 ||
            (sameName && distM <= 140)
          ) {
            seenSiblingKeys.add(sibKey);
            const sibData = collectForPole(candId, meta.code);
            siblingPoleData.set(sibKey, sibData);
            siblingStops.push({
              stopId: candId,
              stopCode: meta.code,
              stopName: meta.name,
              desc: meta.desc,
              feedId,
              lat: meta.lat,
              lon: meta.lon,
              distanceMeters: Math.round(distM),
              directionLabel: sibData.directionLabel,
              headsigns: sibData.headsigns,
              lines: sibData.lines,
            });
          }
        }
      }

      siblingStops.sort((a, b) => {
        const aScore = a.lines.length > 0 ? 0 : 1;
        const bScore = b.lines.length > 0 ? 0 : 1;
        if (aScore !== bScore) return aScore - bScore;
        return a.distanceMeters - b.distanceMeters;
      });
    }

    const cappedSiblings = siblingStops.slice(0, 6);
    const arrivalSiblings = isTrainStation ? siblingStops.slice(0, 24) : cappedSiblings;
    const mergeSiblings = options?.includeSiblings ?? (isTrainStation || isMetroStop);
    let combinedArrivals = [...primaryData.arrivals];
    const allLinesSet = new Set<string>(primaryData.lines);

    const platformTagByStop = new Map<string, string | undefined>();
    if (mergeSiblings && arrivalSiblings.length > 0) {
      const formatPlatformTag = (
        sid: string,
        code: string | undefined,
        dirLabel: string | undefined,
        distM?: number,
      ): string | undefined => {
        if (isTrainStation) {
          const platMatch = /:(?:platform|p):([A-Za-z0-9]+)/i.exec(sid);
          if (platMatch?.[1]) return `Bin. ${platMatch[1]}`;
          // Otherwise leave blank unless Viaggiatreno real-time confirms the actual track ("binarioEffettivo*")
          return undefined;
        }
        return (
          [
            code ? `#${code}` : `#${sid}`,
            dirLabel || (distM !== undefined ? `${distM}m` : undefined),
          ]
            .filter(Boolean)
            .join(' · ') || undefined
        );
      };

      const primaryTag = formatPlatformTag(stopId, resolvedCode, primaryData.directionLabel);
      if (primaryTag) platformTagByStop.set(stopId, primaryTag);
      for (const a of combinedArrivals) {
        a.platformLabel = primaryTag;
      }

      for (const sib of arrivalSiblings) {
        const sibKey = `${sib.feedId ?? ''}:${sib.stopId}`;
        const sibData = siblingPoleData.get(sibKey) ?? collectForPole(sib.stopId, sib.stopCode);
        const sibTag = formatPlatformTag(sib.stopId, sib.stopCode, sib.directionLabel, sib.distanceMeters);
        if (sibTag) platformTagByStop.set(sib.stopId, sibTag);
        for (const l of sibData.lines) allLinesSet.add(l);
        for (const a of sibData.arrivals) {
          a.platformLabel = sibTag;
          combinedArrivals.push(a);
        }
      }
    }

    // Backfill static stop_times.txt to build the complete daily timetable & fill missing RT timestamps
    const poleIdsToResolve = new Set<string>([
      stopId,
      ...(mergeSiblings ? arrivalSiblings.map((s) => s.stopId) : []),
    ]);

    if (poleIdsToResolve.size > 0) {
      const seenTripKeys = new Set<string>(
        combinedArrivals
          .map((a) => (a.tripId ? `${a.stopId ?? stopId}:${a.tripId}` : ''))
          .filter(Boolean),
      );
      const platformByStop = new Map<string, string | undefined>(platformTagByStop);
      for (const a of combinedArrivals) {
        if (a.stopId && a.platformLabel && !platformByStop.has(a.stopId)) {
          platformByStop.set(a.stopId, a.platformLabel);
        }
      }

      for (const { feedId, cfg, staticIdx, tuFeed } of loadedFeeds) {
        if (!cfg.staticGtfsUrl || cfg.staticGtfsUrl.startsWith('http://localhost')) continue;

        const matchingStopsForFeed = new Set<string>();
        for (const pid of poleIdsToResolve) {
          if (schedProviderCoveredStops.has(`${feedId}:${pid}`)) continue;
          if (staticIdx?.stops.has(pid)) matchingStopsForFeed.add(pid);
        }
        if (matchingStopsForFeed.size === 0) continue;

        const stopSchedules = await this.loadStaticStopTimesForStops(cfg, matchingStopsForFeed);
        if (stopSchedules.size === 0) continue;

        const dayInfo = getZonedDayInfo(staticIdx?.agencyTimezone, now);
        const activeToday = staticIdx
          ? getActiveServiceIdsWithFallback(staticIdx, dayInfo.today, dayInfo.weekdayIdx)
          : null;
        const activeYesterday = staticIdx
          ? getActiveServiceIdsWithFallback(staticIdx, dayInfo.yesterday, dayInfo.yesterdayWeekdayIdx)
          : null;
        const activeTomorrow = staticIdx
          ? getActiveServiceIdsWithFallback(staticIdx, dayInfo.tomorrow, dayInfo.tomorrowWeekdayIdx)
          : null;

        const resolveSchedEpoch = (tripId: string, sec: number): number | null => {
          const serviceId = staticIdx?.trips.get(tripId)?.serviceId;
          const okToday = !activeToday || !serviceId || activeToday.has(serviceId);
          const todayMs = dayInfo.midnightEpochMs + sec * 1000;
          if (okToday && (!activeYesterday || sec < 86400 || Math.abs(todayMs - now) < 6 * 3600_000)) {
            return todayMs;
          }
          if (sec >= 86400) {
            const okYest = !activeYesterday || !serviceId || activeYesterday.has(serviceId);
            const yestMs = dayInfo.yesterdayMidnightEpochMs + sec * 1000;
            if (okYest && Math.abs(yestMs - now) < 4 * 3600_000) return yestMs;
          }
          return okToday ? todayMs : null;
        };

        // 1) Fill scheduled & realTimeMs onto existing RT / live entries that lacked timestamps
        for (const a of combinedArrivals) {
          if (a.scheduledTimeMs !== undefined && a.realTimeMs !== undefined) continue;
          if (!a.tripId || !a.stopId) continue;
          const byTrip = stopSchedules.get(a.stopId);
          const schedEntry = byTrip?.get(a.tripId);
          if (!schedEntry) continue;
          const schedMs = dayInfo.midnightEpochMs + schedEntry.sec * 1000;
          const delayMs = typeof a.delaySec === 'number' ? a.delaySec * 1000 : 0;
          a.scheduledTimeMs = schedMs;
          a.realTimeMs = schedMs + delayMs;
          const liveVehicle = vehiclesByTrip.get(a.tripId);
          const tMs = a.realTimeMs ?? a.scheduledTimeMs;
          const isAncient = typeof tMs === 'number' && tMs < now - 15 * 60_000;
          const enRouteBeforeStop =
            !isAncient &&
            liveVehicle?.meta?.stopSequence !== undefined &&
            schedEntry.seq !== undefined &&
            liveVehicle.meta.stopSequence <= schedEntry.seq;
          a.isPassed = enRouteBeforeStop ? false : (a.realTimeMs ?? a.scheduledTimeMs) < now - 90_000;
        }

        // 2) Add upcoming scheduled trips (and late in-progress trips) active on today's GTFS service calendar
        const addedUpcoming: StopArrivalInfo[] = [];
        const addedPassed: StopArrivalInfo[] = [];
        const emittedSchedKeys = new Set<string>();
        for (const [sid, byTrip] of stopSchedules) {
          const stopMeta = staticIdx?.stops.get(sid);
          const platformLabel = platformByStop.get(sid);
          const resolvedStopType = this.resolveStopVehicleType(
            feedId,
            sid,
            stopMeta?.name || resolvedName || '',
            cfg,
            staticIdx,
          );
          for (const [tripId, schedEntry] of byTrip) {
            const key = `${sid}:${tripId}`;
            if (seenTripKeys.has(key)) continue;

            const tripMeta = staticIdx?.trips.get(tripId);
            const routeMeta = tripMeta ? staticIdx?.routes.get(tripMeta.routeId) : undefined;
            const isMetroRoute =
              routeMeta?.routeType === 1 ||
              routeMeta?.routeType === 401 ||
              routeMeta?.routeType === 402;
            if (!isMetroStop && !isTrainStation && resolvedStopType !== 'metro' && isMetroRoute) {
              continue;
            }

            const schedMs = resolveSchedEpoch(tripId, schedEntry.sec);
            if (schedMs === null) continue;

            const withinLiveHorizon = Math.abs(schedMs - now) <= 5 * 3600_000;
            const tuEntry = withinLiveHorizon ? tuFeed?.byTripId.get(tripId) : undefined;
            const tuStopMatch = tuEntry?.stopUpdates.find(
              (su) =>
                (su.stopId && su.stopId === sid) ||
                (su.sequence !== undefined && su.sequence === schedEntry.seq),
            );
            if (tuStopMatch?.isSkipped) continue;

            const liveVehicle = withinLiveHorizon ? vehiclesByTrip.get(tripId) : undefined;
            const isAncient = schedMs < now - 15 * 60_000;
            const enRouteBeforeStop =
              !isAncient &&
              liveVehicle?.meta?.stopSequence !== undefined &&
              schedEntry.seq !== undefined &&
              liveVehicle.meta.stopSequence <= schedEntry.seq;

            const rawEffDelay = tuStopMatch?.delaySec ?? tuEntry?.delaySec;
            const effDelay =
              typeof rawEffDelay === 'number' && Math.abs(rawEffDelay) <= 4 * 3600
                ? rawEffDelay
                : undefined;
            const validTuArr =
              tuStopMatch?.arrivalTimeMs !== undefined &&
              Math.abs(tuStopMatch.arrivalTimeMs - schedMs) <= 4 * 3600_000
                ? tuStopMatch.arrivalTimeMs
                : undefined;
            let rtMs =
              validTuArr ??
              (typeof effDelay === 'number' ? schedMs + effDelay * 1000 : schedMs);

            if (enRouteBeforeStop && rtMs < now) {
              const stopsAway = Math.max(1, (schedEntry.seq ?? 1) - (liveVehicle!.meta!.stopSequence ?? 0));
              rtMs = Math.max(rtMs, now + Math.min(25, stopsAway) * 60_000);
            }

            const endOfServiceMs = dayInfo.midnightEpochMs + 29 * 3600_000;
            // Skip stale post-midnight leftovers from yesterday's service day
            if (schedMs < dayInfo.midnightEpochMs && rtMs < now - 35 * 60_000) continue;
            if (schedMs > endOfServiceMs) continue;

            const isPassed = enRouteBeforeStop ? false : rtMs < now - 90_000;

            const rawShort =
              routeMeta?.shortName ||
              liveVehicle?.meta?.routeId ||
              tripMeta?.routeId ||
              liveVehicle?.callsign ||
              '';
            const classified = cfg.classify ? cfg.classify(rawShort, '') : undefined;
            const vType =
              (isMetroRoute ? 'metro' : classified?.type) ?? resolvedStopType ?? cfg.defaultType;
            const line =
              classified?.cleanRoute ||
              rawShort ||
              (vType === 'train' ? 'TRENO' : vType === 'metro' ? 'M' : vType === 'tram' ? 'TRAM' : 'BUS');
            const destLabel = tripMeta?.headsign?.trim() || routeMeta?.longName || undefined;
            const schedDedupKey = `${sid}|${line}|${schedMs}|${normalizeStopName(destLabel || '')}`;
            if (emittedSchedKeys.has(schedDedupKey)) continue;

            seenTripKeys.add(key);
            emittedSchedKeys.add(schedDedupKey);
            allLinesSet.add(line);
            const item: StopArrivalInfo = {
              tripId,
              vehicleId: liveVehicle?.id,
              vehicleType: liveVehicle?.type ?? vType,
              line,
              operator: liveVehicle?.meta?.operator || cfg.operator,
              source: liveVehicle?.meta?.source || feedId,
              destination: destLabel,
              stopId: sid,
              stopCode: stopMeta?.code,
              platformLabel,
              scheduledTimeMs: schedMs,
              realTimeMs: rtMs,
              delaySec: effDelay ?? (enRouteBeforeStop && rtMs > schedMs ? Math.round((rtMs - schedMs) / 1000) : undefined),
              isCancelled: tuEntry?.isCancelled || undefined,
              isLive: Boolean(liveVehicle || tuEntry),
              isPassed,
            };
            if (isPassed) addedPassed.push(item);
            else addedUpcoming.push(item);
          }
        }

        // 3) Late-night / end-of-day continuation: include tomorrow's earliest departures
        //    at late evening (>= 20:00 local) when fewer than 12 departures remain, or after 16:00 when 0 remain today
        const existingUpcomingCount = combinedArrivals.filter((a) => !a.isPassed).length;
        const tomorrowStatic: StopArrivalInfo[] = [];
        const localElapsedMs = now - dayInfo.midnightEpochMs;
        if (
          (localElapsedMs >= 20 * 3600_000 && existingUpcomingCount + addedUpcoming.length < 12) ||
          (localElapsedMs >= 16 * 3600_000 && existingUpcomingCount + addedUpcoming.length === 0)
        ) {
          const tomorrowEndMs = dayInfo.tomorrowMidnightEpochMs + 24 * 3600_000;
          for (const [sid, byTrip] of stopSchedules) {
            const stopMeta = staticIdx?.stops.get(sid);
            const platformLabel = platformByStop.get(sid);
            const resolvedStopType = this.resolveStopVehicleType(
              feedId,
              sid,
              stopMeta?.name || resolvedName || '',
              cfg,
              staticIdx,
            );
            for (const [tripId, schedEntry] of byTrip) {
              if (schedEntry.sec >= 86400) continue;
              const nextKey = `${sid}:${tripId}:next`;
              if (seenTripKeys.has(nextKey)) continue;

              const tripMeta = staticIdx?.trips.get(tripId);
              if (
                activeTomorrow &&
                staticIdx?.trips.size &&
                (!tripMeta?.serviceId || !activeTomorrow.has(tripMeta.serviceId))
              ) {
                continue;
              }
              const routeMeta = tripMeta ? staticIdx?.routes.get(tripMeta.routeId) : undefined;
              const isMetroRoute =
                routeMeta?.routeType === 1 ||
                routeMeta?.routeType === 401 ||
                routeMeta?.routeType === 402;
              if (!isMetroStop && !isTrainStation && resolvedStopType !== 'metro' && isMetroRoute) {
                continue;
              }

              const schedMs = dayInfo.tomorrowMidnightEpochMs + schedEntry.sec * 1000;
              if (schedMs <= Math.max(now, dayInfo.tomorrowMidnightEpochMs)) continue;
              if (schedMs > tomorrowEndMs) continue;

              const rawShort = routeMeta?.shortName || tripMeta?.routeId || '';
              const classified = cfg.classify ? cfg.classify(rawShort, '') : undefined;
              const vType =
                (isMetroRoute ? 'metro' : classified?.type) ?? resolvedStopType ?? cfg.defaultType;
              const line =
                classified?.cleanRoute ||
                rawShort ||
                (vType === 'train' ? 'TRENO' : vType === 'metro' ? 'M' : vType === 'tram' ? 'TRAM' : 'BUS');
              const dedupKey = `${sid}|${tripMeta?.routeId ?? line}|${schedMs}`;
              if (emittedSchedKeys.has(dedupKey)) continue;

              seenTripKeys.add(nextKey);
              emittedSchedKeys.add(dedupKey);
              allLinesSet.add(line);
              tomorrowStatic.push({
                tripId,
                vehicleType: vType,
                line,
                operator: cfg.operator,
                source: feedId,
                destination: tripMeta?.headsign?.trim() || routeMeta?.longName || undefined,
                stopId: sid,
                stopCode: stopMeta?.code,
                platformLabel,
                scheduledTimeMs: schedMs,
                realTimeMs: schedMs,
                isLive: false,
                isPassed: false,
              });
            }
          }
          tomorrowStatic.sort(
            (a, b) => (a.scheduledTimeMs ?? 0) - (b.scheduledTimeMs ?? 0),
          );
        }

        addedUpcoming.sort(
          (a, b) => (a.realTimeMs ?? a.scheduledTimeMs ?? 0) - (b.realTimeMs ?? b.scheduledTimeMs ?? 0),
        );
        // Keep most recent passed departures first when capping at 600 total so "Mostra prima" always has recent trains
        addedPassed.sort(
          (a, b) => (b.realTimeMs ?? b.scheduledTimeMs ?? 0) - (a.realTimeMs ?? a.scheduledTimeMs ?? 0),
        );
        const upcomingWithTomorrow = [...addedUpcoming, ...tomorrowStatic.slice(0, 120)];
        const remainingSlot = Math.max(0, 600 - upcomingWithTomorrow.length);
        const recentPassed = addedPassed.slice(0, remainingSlot).reverse();
        combinedArrivals.push(...upcomingWithTomorrow, ...recentPassed);
      }
    }

    // Deduplicate redundant untimed (--:--) entries whenever timed arrivals exist for the same line/direction
    const timedLineDestKeys = new Set<string>();
    for (const a of combinedArrivals) {
      if ((a.realTimeMs ?? a.scheduledTimeMs) !== undefined) {
        timedLineDestKeys.add(`${a.line}|${a.destination || ''}`);
      }
    }
    const untimedCountPerKey = new Map<string, number>();
    combinedArrivals = combinedArrivals.filter((a) => {
      if ((a.realTimeMs ?? a.scheduledTimeMs) !== undefined) return true;
      const k = `${a.line}|${a.destination || ''}`;
      if (timedLineDestKeys.has(k)) return false;
      const count = untimedCountPerKey.get(k) ?? 0;
      if (count >= 1) return false;
      untimedCountPerKey.set(k, count + 1);
      return true;
    });

    // Prune stale departures that occurred prior to today's service day (older than midnight - 4h)
    const todayMidnightApprox = new Date(now).setHours(0, 0, 0, 0);
    combinedArrivals = combinedArrivals.filter((a) => {
      const t = a.realTimeMs ?? a.scheduledTimeMs;
      return typeof t !== 'number' || t >= todayMidnightApprox - 4 * 3600_000;
    });

    combinedArrivals.sort((a, b) => {
      const aPassed = a.isPassed ? 1 : 0;
      const bPassed = b.isPassed ? 1 : 0;
      if (aPassed !== bPassed) return aPassed - bPassed;
      const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
      return at - bt;
    });

    // Guarantee per-line fairness across upcoming trips while keeping the full daily timetable
    const perLinePicked = new Map<string, number>();
    const guaranteed: StopArrivalInfo[] = [];
    const overflow: StopArrivalInfo[] = [];
    for (const a of combinedArrivals) {
      if (!a.isPassed) {
        const count = perLinePicked.get(a.line) ?? 0;
        if (count < 12) {
          guaranteed.push(a);
          perLinePicked.set(a.line, count + 1);
          continue;
        }
      }
      overflow.push(a);
    }
    const maxArrivals = 600;
    const slicedArrivals = [...guaranteed, ...overflow]
      .slice(0, maxArrivals)
      .sort((a, b) => {
        const aPassed = a.isPassed ? 1 : 0;
        const bPassed = b.isPassed ? 1 : 0;
        if (aPassed !== bPassed) return aPassed - bPassed;
        const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
        const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
        return at - bt;
      });

    // Enrich rail arrivals/departures with origin station + terminal arrival detection (capolinea)
    const normResolvedStation = normalizeStopName(resolvedName);
    if (isTrainStation && this.diskCache.enabled) {
      const tripsByFeed = new Map<string, Set<string>>();
      for (const a of slicedArrivals) {
        if (a.vehicleType !== 'train' || !a.tripId || !a.source) continue;
        let set = tripsByFeed.get(a.source);
        if (!set) {
          set = new Set<string>();
          tripsByFeed.set(a.source, set);
        }
        if (set.size < 220) set.add(a.tripId);
      }
      await Promise.all(
        Array.from(tripsByFeed.entries()).map(async ([fid, tripIds]) => {
          const tripMap = await this.diskCache.lookupBatchTripStops(fid, tripIds).catch(() => null);
          if (!tripMap || tripMap.size === 0) return;
          const idx = loadedFeeds.find((f) => f.feedId === fid)?.staticIdx;
          for (const a of slicedArrivals) {
            if (a.source !== fid || !a.tripId) continue;
            const seqList = tripMap.get(a.tripId);
            if (!seqList || seqList.length < 2) continue;
            const firstStop = seqList[0];
            const lastStop = seqList[seqList.length - 1];
            const firstName = idx?.stops.get(firstStop.stopId)?.name;
            const lastName = idx?.stops.get(lastStop.stopId)?.name;
            if (firstName && !a.origin) {
              a.origin = firstName;
            }
            const isAtLastStop =
              lastStop.stopId === a.stopId ||
              (Boolean(normResolvedStation) &&
                Boolean(lastName) &&
                normalizeStopName(lastName!) === normResolvedStation);
            a.movement = isAtLastStop ? 'arrival' : 'departure';
          }
        }),
      );
    }

    for (const a of slicedArrivals) {
      if ((a.vehicleType === 'train' || isTrainStation) && !a.movement) {
        const destNorm = a.destination ? normalizeStopName(a.destination) : '';
        if (normResolvedStation.length >= 3 && destNorm === normResolvedStation) {
          a.movement = 'arrival';
        } else {
          a.movement = 'departure';
        }
      }
    }

    if (
      isTrainStation &&
      resolvedName &&
      this.allowViaggiatreno &&
      typeof resolvedLat === 'number' &&
      typeof resolvedLon === 'number' &&
      resolvedLat >= 35 &&
      resolvedLat <= 48 &&
      resolvedLon >= 6 &&
      resolvedLon <= 19
    ) {
      const hints = await raceWithTimeout(
        this.viaggiatreno.getStationTrainHints(resolvedName),
        1_200,
        new Map(),
      );
      if (hints.size > 0) {
        let updatedTiming = false;
        const matchedHintKeys = new Set<string>();
        for (const a of slicedArrivals) {
          const hint = matchViaggiatrenoHint(hints, {
            line: a.line,
            tripId: a.tripId,
            scheduledTimeMs: a.scheduledTimeMs,
            feedId: a.source || resolvedFeedId,
            operator: a.operator,
          });
          if (!hint) continue;
          matchedHintKeys.add(hint.trainNumber);
          if (hint.confirmedPlatform) {
            a.confirmedPlatform = hint.confirmedPlatform;
            a.platformLabel = hint.confirmedPlatform;
            a.isPlatformConfirmed = true;
          }
          if (hint.atPlatform !== undefined) {
            a.atPlatform = hint.atPlatform;
          }
          if (hint.arrived) {
            a.isPassed = true;
            a.atPlatform = false;
          } else if (a.isPassed && ((a.realTimeMs ?? a.scheduledTimeMs ?? 0) > now - 60_000 || a.atPlatform)) {
            // If Viaggiatreno reports the train has NOT arrived and departure is in the future, it has not passed yet!
            a.isPassed = false;
          }
          if (hint.scheduledPlatform) {
            a.scheduledPlatform = hint.scheduledPlatform;
            if (!a.confirmedPlatform) {
              a.platformLabel = hint.scheduledPlatform;
              a.isPlatformConfirmed = false;
            }
          } else if (!a.platformLabel && hint.platform) {
            a.platformLabel = /^bin/i.test(hint.platform) ? hint.platform : `Bin. ${hint.platform}`;
            a.isPlatformConfirmed = hint.isPlatformConfirmed ?? true;
          }
          if (hint.origin && !a.origin) {
            a.origin = hint.origin;
          }
          if (hint.board === 'arrival') {
            a.movement = 'arrival';
          } else if (hint.board === 'departure') {
            a.movement = 'departure';
          }
          if (hint.category && /^(?:TRAIN|REG|R|TRENO)$/i.test(a.line.trim())) {
            a.line = hint.category;
            allLinesSet.add(a.line);
          }
          if (hint.trainNumber && /^(RV|FR|FA|FB|IC|ICN|EC|EN|SFM|REG|R)$/i.test(a.line.trim())) {
            const prefix = a.line.trim().toUpperCase();
            if (!prefix.includes(hint.trainNumber)) {
              a.line = `${prefix} ${hint.trainNumber}`;
              allLinesSet.add(a.line);
            }
          }
          if (hint.cancelled) {
            a.isCancelled = true;
            a.isLive = true;
            updatedTiming = true;
          }
          if (typeof hint.delaySec === 'number' && (typeof a.delaySec !== 'number' || (!a.isLive && hint.delaySec !== 0))) {
            a.delaySec = hint.delaySec;
            const baseSched = a.scheduledTimeMs ?? hint.scheduledTimeMs ?? a.realTimeMs;
            if (baseSched !== undefined) {
              a.scheduledTimeMs = baseSched;
              a.realTimeMs = baseSched + hint.delaySec * 1000;
              if (hint.arrived) {
                a.isPassed = true;
              } else if (hint.atPlatform || a.realTimeMs > now - 60_000) {
                a.isPassed = false;
              } else {
                a.isPassed = a.realTimeMs < now - 45_000;
              }
            }
            a.isLive = true;
            updatedTiming = true;
          }
        }

        // Synthesize any active Viaggiatreno trains not already matched to GTFS trips
        for (const [tNum, hint] of hints) {
          if (matchedHintKeys.has(tNum)) continue;
          const schedMs = hint.scheduledTimeMs ?? (hint.realTimeMs ? hint.realTimeMs - (hint.delaySec ?? 0) * 1000 : undefined);
          const realMs = hint.realTimeMs ?? (schedMs && hint.delaySec !== undefined ? schedMs + hint.delaySec * 1000 : schedMs);
          if (!realMs && !schedMs) continue;
          const tTime = realMs ?? schedMs ?? 0;
          if (tTime < now - 3 * 3600_000 || tTime > now + 6 * 3600_000) continue;
          const isArr = hint.board === 'arrival';
          const linePrefix = hint.category || 'REG';
          const line = `${linePrefix} ${tNum}`;
          allLinesSet.add(line);
          const isPassed = hint.arrived ? true : (hint.atPlatform || tTime > now - 60_000) ? false : tTime < now - 45_000;
          slicedArrivals.push({
            source: resolvedFeedId || 'italia-trenitalia',
            stopId,
            tripId: `vt:${tNum}`,
            line,
            destination: hint.destination || resolvedName || '',
            origin: hint.origin,
            movement: isArr ? 'arrival' : 'departure',
            scheduledTimeMs: schedMs,
            realTimeMs: realMs,
            delaySec: hint.delaySec,
            isPassed,
            isCancelled: Boolean(hint.cancelled),
            isLive: true,
            atPlatform: hint.atPlatform,
            platformLabel: hint.platform,
            scheduledPlatform: hint.scheduledPlatform,
            confirmedPlatform: hint.confirmedPlatform,
            isPlatformConfirmed: hint.isPlatformConfirmed,
            vehicleType: 'train',
          });
          updatedTiming = true;
        }

        // Fill remaining train numbers from GTFS tripId/vehicleId if not already set by Viaggiatreno hint
        for (const a of slicedArrivals) {
          if (a.vehicleType === 'train' && /^(RV|FR|FA|FB|IC|ICN|EC|EN|SFM|REG|R|TGV|INOUI|OUIGO|LYRIA|ITALO|TER|ICE)$/i.test(a.line.trim())) {
            const rawTrainNum = extractRailTrainNumberStructured({ tripId: a.tripId });
            if (rawTrainNum && rawTrainNum.length >= 2) {
              const prefix = a.line.trim().toUpperCase();
              a.line = `${prefix} ${rawTrainNum}`;
              allLinesSet.add(a.line);
            }
          }
        }
        if (updatedTiming) {
          slicedArrivals.sort((a, b) => {
            const aPassed = a.isPassed ? 1 : 0;
            const bPassed = b.isPassed ? 1 : 0;
            if (aPassed !== bPassed) return aPassed - bPassed;
            const at = a.realTimeMs ?? a.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
            const bt = b.realTimeMs ?? b.scheduledTimeMs ?? Number.MAX_SAFE_INTEGER;
            return at - bt;
          });
        }
      }
    }

    const dedupedArrivals = deduplicateStationArrivals(slicedArrivals, isTrainStation);
    slicedArrivals.length = 0;
    slicedArrivals.push(...dedupedArrivals);

    const finalLines = Array.from(allLinesSet);

    // Build all route shapes serving this station/stop + full set of live vehicles on those routes
    const servingSet = new Set<string>();
    const lineVehicleMap = new Map<string, Set<string>>();
    const lineTypeMap = new Map<string, VehicleType>();
    const lineFeedMap = new Map<string, string>();

    const primaryFeedType = resolvedFeedId ? this.feedsById.get(resolvedFeedId)?.defaultType : undefined;
    for (const a of slicedArrivals) {
      const upperLine = a.line.trim().toUpperCase();
      if (!lineTypeMap.has(upperLine)) lineTypeMap.set(upperLine, a.vehicleType);
      if (a.vehicleId) {
        servingSet.add(a.vehicleId);
        let set = lineVehicleMap.get(upperLine);
        if (!set) {
          set = new Set<string>();
          lineVehicleMap.set(upperLine, set);
        }
        set.add(a.vehicleId);
        const src = a.vehicleId.split(':')[0];
        if (!lineFeedMap.has(upperLine) && this.feedsById.has(src)) {
          lineFeedMap.set(upperLine, src);
        }
      }
    }

    const lineUpperSet = new Set(finalLines.map((l) => l.trim().toUpperCase()));
    const allowedStopTypes = new Set<VehicleType>(lineTypeMap.values());
    if (allowedStopTypes.size === 0 && primaryFeedType) {
      allowedStopTypes.add(primaryFeedType);
    }

    for (const v of candidateVehicles) {
      if (allowedStopTypes.size > 0 && !allowedStopTypes.has(v.type)) continue;
      const vSrc = v.meta?.source || v.id.split(':')[0];
      if (resolvedFeedId && vSrc !== resolvedFeedId && allowedStopTypes.size === 1 && !allowedStopTypes.has('train')) {
        continue;
      }
      const rawLine = (v.meta?.routeId || v.callsign || '').replace(/^(GTT|ATM|ATAC|TRENITALIA|ITALO)\s+/i, '').trim().toUpperCase();
      const stripped = rawLine.endsWith('U') && rawLine.length > 1 ? rawLine.slice(0, -1) : rawLine;
      const matchedLine = lineUpperSet.has(rawLine) ? rawLine : lineUpperSet.has(stripped) ? stripped : null;
      if (matchedLine) {
        servingSet.add(v.id);
        let set = lineVehicleMap.get(matchedLine);
        if (!set) {
          set = new Set<string>();
          lineVehicleMap.set(matchedLine, set);
        }
        set.add(v.id);
        if (!lineFeedMap.has(matchedLine) && this.feedsById.has(vSrc)) {
          lineFeedMap.set(matchedLine, vSrc);
        }
      }
    }

    // Build unified multi-branch route shapes radiating from this station/stop
    interface BranchCandidate {
      branchKey: string;
      line: string;
      headsign?: string;
      feedId: string;
      vehicleType: VehicleType;
      tripId?: string;
      shapeId?: string;
      stops?: StopLineBranchStop[];
      stopUpdatePoints?: Array<{ lat: number; lon: number }>;
      vehicleIds: Set<string>;
      fromFallback?: boolean;
    }

    const loadedByFeedId = new Map(loadedFeeds.map((f) => [f.feedId, f]));
    const branchCandidates = new Map<string, BranchCandidate>();
    const coveredLines = new Set<string>();

    const sampleBranchStops = (
      stopIds: string[],
      staticIdx: CompactGtfsIndex,
    ): {
      stops?: StopLineBranchStop[];
      stopUpdatePoints?: Array<{ lat: number; lon: number }>;
    } => {
      const pts: Array<{ lat: number; lon: number }> = [];
      const bStops: StopLineBranchStop[] = [];
      for (let i = 0; i < stopIds.length; i++) {
        const sid = stopIds[i];
        const sm = staticIdx.stops.get(sid);
        if (!sm) continue;
        pts.push({ lat: sm.lat, lon: sm.lon });
        bStops.push({
          id: sid,
          name: sm.name,
          lat: sm.lat,
          lon: sm.lon,
          isTerminus: i === stopIds.length - 1,
        });
      }
      if (pts.length < 2) return {};
      const stops =
        bStops.length <= 16
          ? bStops
          : bStops.filter(
              (st, idx) =>
                idx === 0 ||
                idx === bStops.length - 1 ||
                st.id === stopId ||
                idx % Math.ceil(bStops.length / 14) === 0,
            );
      return { stops, stopUpdatePoints: pts };
    };

    const registerBranchCandidate = (opts: {
      line: string;
      headsign?: string;
      feedId: string;
      vehicleType: VehicleType;
      tripId?: string;
      vehicleId?: string;
      fromFallback?: boolean;
    }) => {
      const upperLine = opts.line.trim().toUpperCase();
      if (!upperLine || !opts.feedId) return;
      const loaded = loadedByFeedId.get(opts.feedId);
      const staticIdx = loaded?.staticIdx ?? null;
      const tripMeta = opts.tripId ? staticIdx?.trips.get(opts.tripId) : undefined;
      const tuEntry = opts.tripId ? loaded?.tuFeed?.byTripId.get(opts.tripId) : undefined;
      const effRouteId = tripMeta?.routeId || tuEntry?.routeId;
      const effDir = tripMeta?.directionId ?? 0;
      const fallbackShapeTrip = effRouteId
        ? staticIdx?.routeFallbackTrips.get(`${effRouteId}:${effDir}`) ||
          staticIdx?.routeFallbackTrips.get(effRouteId)
        : undefined;
      const shapeId = tripMeta?.shapeId || fallbackShapeTrip?.shapeId || undefined;
      const headsign = opts.headsign || tripMeta?.headsign || undefined;
      const branchKey = shapeId
        ? `${opts.feedId}:sh:${shapeId}`
        : headsign
          ? `${opts.feedId}:${upperLine}:hs:${headsign.trim().toUpperCase()}`
          : opts.tripId
            ? `${opts.feedId}:${upperLine}:tr:${opts.tripId}`
            : `${opts.feedId}:${upperLine}:fallback`;

      let existing = branchCandidates.get(branchKey);
      if (!existing) {
        const maxBranches = isTrainStation ? 28 : 22;
        if (branchCandidates.size >= maxBranches) return;
        let stops: StopLineBranchStop[] | undefined;
        let stopUpdatePoints: Array<{ lat: number; lon: number }> | undefined;
        if (tuEntry && tuEntry.stopUpdates.length >= 2 && staticIdx) {
          const sampled = sampleBranchStops(
            tuEntry.stopUpdates.map((stu) => stu.stopId),
            staticIdx,
          );
          stops = sampled.stops;
          stopUpdatePoints = sampled.stopUpdatePoints;
        } else if (opts.tripId && staticIdx) {
          const cachedTripStops = this.tripStopTimesCache.get(`${opts.feedId}:${opts.tripId}`);
          if (cachedTripStops && cachedTripStops.length >= 2) {
            const sampled = sampleBranchStops(
              cachedTripStops.map((st) => st.stopId),
              staticIdx,
            );
            stops = sampled.stops;
            stopUpdatePoints = sampled.stopUpdatePoints;
          }
        }
        existing = {
          branchKey,
          line: opts.line,
          headsign,
          feedId: opts.feedId,
          vehicleType: opts.vehicleType,
          tripId: opts.tripId,
          shapeId,
          stops,
          stopUpdatePoints,
          vehicleIds: new Set(lineVehicleMap.get(upperLine) ?? []),
          fromFallback: opts.fromFallback,
        };
        branchCandidates.set(branchKey, existing);
        coveredLines.add(upperLine);
      }
      if (opts.vehicleId) existing.vehicleIds.add(opts.vehicleId);
    };

    for (const a of slicedArrivals) {
      const upper = a.line.trim().toUpperCase();
      const vSrc = a.vehicleId?.split(':')[0];
      const fId = (vSrc && this.feedsById.has(vSrc) ? vSrc : undefined) || lineFeedMap.get(upper) || resolvedFeedId || '';
      registerBranchCandidate({
        line: a.line,
        headsign: a.destination,
        feedId: fId,
        vehicleType: a.vehicleType,
        tripId: a.tripId,
        vehicleId: a.vehicleId,
      });
    }

    for (const v of candidateVehicles) {
      if (!servingSet.has(v.id)) continue;
      const vSrc = v.meta?.source || v.id.split(':')[0];
      const rawLine = (v.meta?.routeId || v.callsign || '').replace(/^(GTT|ATM|ATAC|TRENITALIA)\s+/i, '').trim();
      const lineLabel = rawLine.endsWith('U') && rawLine.length > 1 ? rawLine.slice(0, -1) : rawLine;
      if (lineLabel && this.feedsById.has(vSrc)) {
        registerBranchCandidate({
          line: lineLabel,
          feedId: vSrc,
          vehicleType: v.type,
          tripId: v.meta?.tripId,
          vehicleId: v.id,
        });
      }
    }

    for (const lineName of finalLines.slice(0, 12)) {
      const upper = lineName.trim().toUpperCase();
      if (coveredLines.has(upper)) continue;
      const fId = lineFeedMap.get(upper) || resolvedFeedId || '';
      if (!fId) continue;
      registerBranchCandidate({
        line: lineName,
        feedId: fId,
        vehicleType:
          lineTypeMap.get(upper) ||
          this.feedsById.get(fId)?.defaultType ||
          primaryFeedType ||
          'bus',
        fromFallback: true,
      });
    }

    // Batch-fetch missing static trip stop sequences concurrently per feed so every train branch gets full stops in a single pass
    const missingByFeed = new Map<string, Set<string>>();
    for (const cand of branchCandidates.values()) {
      if (cand.shapeId || (cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) || !cand.tripId) {
        continue;
      }
      const loaded = loadedByFeedId.get(cand.feedId);
      if (
        loaded?.staticIdx &&
        loaded.cfg.staticGtfsUrl &&
        !loaded.cfg.staticGtfsUrl.startsWith('http://localhost')
      ) {
        let set = missingByFeed.get(cand.feedId);
        if (!set) {
          set = new Set<string>();
          missingByFeed.set(cand.feedId, set);
        }
        set.add(cand.tripId);
      }
    }
    if (missingByFeed.size > 0) {
      const batchResults = await Promise.all(
        Array.from(missingByFeed.entries()).map(async ([fId, tripIds]) => {
          const loaded = loadedByFeedId.get(fId);
          if (!loaded) return [fId, new Map<string, StaticStopTimeEntry[]>()] as const;
          const stopsMap = await Promise.race([
            this.loadBatchTripStopTimes(loaded.cfg, tripIds).catch(
              () => new Map<string, StaticStopTimeEntry[]>(),
            ),
            new Promise<Map<string, StaticStopTimeEntry[]>>((resolve) =>
              setTimeout(() => resolve(new Map()), 2500),
            ),
          ]);
          return [fId, stopsMap] as const;
        }),
      );
      const batchByFeed = new Map(batchResults);
      for (const cand of branchCandidates.values()) {
        if (cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) continue;
        if (!cand.tripId) continue;
        const staticIdx = loadedByFeedId.get(cand.feedId)?.staticIdx;
        const rows = batchByFeed.get(cand.feedId)?.get(cand.tripId);
        if (!staticIdx || !rows || rows.length < 2) continue;
        const sampled = sampleBranchStops(
          rows.map((st) => st.stopId),
          staticIdx,
        );
        cand.stops = sampled.stops ?? cand.stops;
        cand.stopUpdatePoints = sampled.stopUpdatePoints;
      }
    }

    let urbanSnapBudget = 3;
    const branchSnapJobs = Array.from(branchCandidates.values()).map((cand) => ({
      cand,
      allowNetworkSnap:
        isTrainStation || cand.vehicleType === 'train' || urbanSnapBudget-- > 0,
    }));

    const resolvedRawShapes = await Promise.all(
      branchSnapJobs.map(async ({ cand, allowNetworkSnap }): Promise<StopLineShape | null> => {
        const loaded = loadedByFeedId.get(cand.feedId);
        let shape: Array<[number, number]> = [];
        for (const vid of cand.vehicleIds) {
          const cachedRoute = this.resolvedCache.get(vid);
          if (cachedRoute && cachedRoute.expiresAt > now && cachedRoute.data.shape.length >= 2) {
            shape = cachedRoute.data.shape;
            if (!cand.stops && cachedRoute.data.allStops.length >= 2) {
              cand.stops = cachedRoute.data.allStops.slice(0, 16).map((st, idx, arr) => ({
                id: st.id,
                name: st.name,
                lat: st.lat,
                lon: st.lon,
                isTerminus: idx === arr.length - 1,
              }));
            }
            break;
          }
        }
        if (shape.length < 2 && cand.shapeId && loaded?.staticIdx) {
          const flat = loaded.staticIdx.shapes.get(cand.shapeId);
          if (flat) {
            for (let i = 0; i < flat.length; i += 2) {
              shape.push([flat[i], flat[i + 1]]);
            }
          }
        }
        if (shape.length < 2 && cand.stopUpdatePoints && cand.stopUpdatePoints.length >= 2) {
          const cachedShape = this.routeGeometry.getCachedShape(cand.branchKey);
          if (cachedShape && cachedShape.length >= 2) {
            shape = cachedShape;
          } else if (allowNetworkSnap) {
            const isRail = cand.vehicleType === 'train';
            const snapTimeoutMs = isRail ? 900 : 650;
            const snapped = await Promise.race([
              this.routeGeometry
                .snapStopsToNetwork(cand.branchKey, cand.vehicleType, cand.stopUpdatePoints, {
                  allowSegmentedFallback: false,
                  maxWaypoints: isRail ? 12 : 14,
                  timeoutMs: snapTimeoutMs,
                })
                .catch(() => [] as Array<[number, number]>),
              new Promise<Array<[number, number]>>((resolve) =>
                setTimeout(() => resolve([]), snapTimeoutMs + 200),
              ),
            ]);
            shape =
              snapped.length >= 2 ? snapped : cand.stopUpdatePoints.map((p) => [p.lat, p.lon]);
          } else {
            shape = cand.stopUpdatePoints.map((p) => [p.lat, p.lon]);
          }
        }
        if (shape.length < 2 && !cand.fromFallback) {
          shape = await Promise.race([
            this.getLineShape(cand.feedId, cand.line).catch(() => []),
            new Promise<Array<[number, number]>>((resolve) => setTimeout(() => resolve([]), 1000)),
          ]);
        }
        if (shape.length < 2) return null;

        // If fallback shape came from a wide regional line name (e.g. generic RV), ensure it passes near this station
        if (cand.fromFallback && resolvedLat !== undefined && resolvedLon !== undefined) {
          let minDist = Number.POSITIVE_INFINITY;
          for (let i = 0; i < shape.length; i += Math.max(1, Math.floor(shape.length / 40))) {
            const d = haversineDistanceMeters(resolvedLat, resolvedLon, shape[i][0], shape[i][1]);
            if (d < minDist) minDist = d;
          }
          const maxTolerance = cand.vehicleType === 'train' ? 4_500 : 1_800;
          if (minDist > maxTolerance) return null;
        }

        return {
          line: cand.line,
          branchId: cand.branchKey,
          headsign: cand.headsign,
          vehicleType: cand.vehicleType,
          shape,
          stops: cand.stops,
          vehicleIds: Array.from(cand.vehicleIds),
        };
      }),
    );

    // Deduplicate geometrically identical branches while merging their vehicle IDs
    const dedupedShapesMap = new Map<string, StopLineShape>();
    for (const item of resolvedRawShapes) {
      if (!item) continue;
      const first = item.shape[0];
      const mid = item.shape[Math.floor(item.shape.length / 2)];
      const last = item.shape[item.shape.length - 1];
      const geoSig = `${item.line.toUpperCase()}|${first[0].toFixed(2)},${first[1].toFixed(2)}>${mid[0].toFixed(2)},${mid[1].toFixed(2)}>${last[0].toFixed(2)},${last[1].toFixed(2)}`;
      const prev = dedupedShapesMap.get(geoSig);
      if (!prev) {
        dedupedShapesMap.set(geoSig, item);
      } else {
        const merged = new Set([...prev.vehicleIds, ...item.vehicleIds]);
        prev.vehicleIds = Array.from(merged);
        if ((!prev.stops || prev.stops.length === 0) && item.stops?.length) {
          prev.stops = item.stops;
        }
      }
    }

    const lineShapes = Array.from(dedupedShapesMap.values());

    // Never show directional compass bearings (Dir. Nord, Dir. Ovest, etc.) or sibling buttons on train stations
    const cleanDirectionLabel = isTrainStation ? undefined : primaryData.directionLabel;
    const cleanSiblings = isTrainStation
      ? []
      : cappedSiblings;

    return {
      stopId,
      stopCode: resolvedCode,
      stopName: resolvedName || stopId,
      desc: resolvedDesc,
      feedId: resolvedFeedId,
      lat: resolvedLat,
      lon: resolvedLon,
      directionLabel: cleanDirectionLabel,
      lines: finalLines,
      siblingStops: cleanSiblings,
      arrivals: slicedArrivals,
      lineShapes,
      servingVehicleIds: Array.from(servingSet),
    };
  }

  private buildTrailRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
  ): VehicleRouteDetails {
    const forwardDist =
      vehicle.type === 'aircraft' ? 45_000 : vehicle.type === 'ship' ? 8_000 : 2_000;
    const projectedPath: Array<[number, number]> =
      vehicle.speed > 0.5
        ? [
            [vehicle.lat, vehicle.lon],
            projectPoint(vehicle.lat, vehicle.lon, vehicle.heading, forwardDist * 0.5),
            projectPoint(vehicle.lat, vehicle.lon, vehicle.heading, forwardDist),
          ]
        : [];

    return {
      vehicleId: vehicle.id,
      routeShortName: vehicle.meta?.routeId,
      destination:
        vehicle.meta?.destination ||
        (vehicle.meta?.origin ? `Origine: ${vehicle.meta.origin}` : undefined),
      previousStops: [],
      upcomingStops: [],
      allStops: [],
      shape: [],
      trail,
      projectedPath,
      source: 'trail',
    };
  }

  private async resolveGtfsRouteFromSqlite(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
    tuFeed: CachedTripUpdatesFeed | null,
    feedId: string,
    feedCfg: TransitFeedConfig,
  ): Promise<VehicleRouteDetails> {
    const tripId = vehicle.meta?.tripId || '';
    const rawRouteId = vehicle.meta?.rawRouteId || vehicle.meta?.routeId || '';
    const shortUpper = (vehicle.meta?.routeId || rawRouteId).trim().toUpperCase();
    const dirId = vehicle.meta?.directionId ?? 0;
    const rawVid = vehicle.meta?.vehicleRawId || '';
    const tuEntry =
      (tripId && tuFeed?.byTripId.get(tripId)) ||
      (rawVid && tuFeed?.byVehicleId.get(rawVid)) ||
      undefined;
    const tuRoute = tuEntry?.routeId || '';

    const ctx = this.sqliteStore.getTripContext(
      feedId,
      tripId,
      rawRouteId,
      shortUpper,
      dirId,
      tuRoute,
    );
    if (!ctx) {
      // Fallback: if tripId/routeId wasn't matched in static SQLite but GTFS-RT TripUpdates has stop updates,
      // resolve those stops directly from SQLite instead of returning an empty trail-only route!
      if (tuEntry && tuEntry.stopUpdates.length >= 2) {
        const stopMap = this.sqliteStore.getStopsByIds(
          feedId,
          tuEntry.stopUpdates.map((s) => s.stopId).filter(Boolean),
        );
        const rtStops: RouteStopInfo[] = [];
        if (stopMap) {
          for (const stu of tuEntry.stopUpdates) {
            const meta = stopMap.get(stu.stopId);
            if (!meta) continue;
            const effDelay = stu.delaySec ?? tuEntry.delaySec;
            const rtMs = stu.arrivalTimeMs;
            rtStops.push({
              id: stu.stopId,
              code: meta.code,
              name: meta.name,
              lat: meta.lat,
              lon: meta.lon,
              sequence: stu.sequence,
              arrivalTimeMs: rtMs,
              realTimeMs: rtMs,
              scheduledTimeMs:
                rtMs !== undefined && typeof effDelay === 'number' ? rtMs - effDelay * 1000 : undefined,
              delaySec: effDelay,
            });
          }
        }
        if (rtStops.length >= 2) {
          const fallbackShape: Array<[number, number]> = rtStops.map((s) => [s.lat, s.lon]);
          let bestIdx = 0;
          let bestDist = Infinity;
          for (let i = 0; i < rtStops.length; i++) {
            const d = haversineDistanceMeters(vehicle.lat, vehicle.lon, rtStops[i].lat, rtStops[i].lon);
            if (d < bestDist) {
              bestDist = d;
              bestIdx = i;
            }
          }
          const nextIdx = bestDist > 60 && bestIdx + 1 < rtStops.length ? bestIdx + 1 : bestIdx;
          rtStops.forEach((s, i) => {
            s.isPassed = i < nextIdx;
            s.isNext = i === nextIdx;
          });
          return {
            vehicleId: vehicle.id,
            source: 'gtfs',
            destination: rtStops[rtStops.length - 1]?.name,
            delaySec: tuEntry.delaySec,
            shape: fallbackShape,
            trail,
            allStops: rtStops,
            previousStops: rtStops.slice(0, nextIdx),
            upcomingStops: rtStops.slice(nextIdx),
            nextStop: rtStops[nextIdx],
          };
        }
      }
      return this.buildTrailRoute(vehicle, trail);
    }

    const primaryTripId = tripId || tuEntry?.tripId || '';
    let staticStops = primaryTripId
      ? await this.loadTripStopTimes(feedCfg, primaryTripId)
      : [];
    if (staticStops.length === 0 && tuEntry?.tripId && tuEntry.tripId !== primaryTripId) {
      staticStops = await this.loadTripStopTimes(feedCfg, tuEntry.tripId);
    }
    if (staticStops.length === 0 && primaryTripId.endsWith('U') && primaryTripId.length > 2) {
      staticStops = await this.loadTripStopTimes(feedCfg, primaryTripId.slice(0, -1));
    }
    if (staticStops.length === 0 && ctx.tripId && ctx.tripId !== primaryTripId) {
      staticStops = await this.loadTripStopTimes(feedCfg, ctx.tripId);
    }

    const neededStopIds = new Set<string>();
    for (const st of staticStops) neededStopIds.add(st.stopId);
    if (tuEntry) {
      for (const stu of tuEntry.stopUpdates) {
        if (stu.stopId) neededStopIds.add(stu.stopId);
      }
    }
    if (vehicle.meta?.stopId) neededStopIds.add(vehicle.meta.stopId);

    const stopsMap =
      this.sqliteStore.getStopsByIds(feedId, Array.from(neededStopIds)) ??
      new Map<string, GtfsStopMeta>();

    const lightIdx = {
      stops: stopsMap,
      agencyTimezone: ctx.agencyTimezone,
    } as Pick<CompactGtfsIndex, 'stops' | 'agencyTimezone'>;

    return this.assembleGtfsRoute({
      vehicle,
      trail,
      tripId,
      rawRouteId,
      tuEntry,
      matchedExactTrip: ctx.matchedExactTrip,
      tripMeta: ctx.tripMeta,
      routeMeta: ctx.routeMeta,
      shape: ctx.shape,
      staticStops,
      stops: lightIdx.stops,
      agencyTimezone: lightIdx.agencyTimezone,
      feedId,
    });
  }

  private async assembleGtfsRoute(params: {
    vehicle: VehicleRecord;
    trail: Array<[number, number]>;
    tripId: string;
    rawRouteId: string;
    tuEntry: CachedTripUpdateEntry | undefined;
    matchedExactTrip: boolean;
    tripMeta: { routeId: string; headsign: string; shapeId: string; directionId: number } | undefined;
    routeMeta: { shortName: string; longName: string; routeType?: number } | undefined;
    shape: Array<[number, number]>;
    staticStops: StaticStopTimeEntry[];
    stops: Map<string, GtfsStopMeta>;
    agencyTimezone?: string;
    feedId: string;
  }): Promise<VehicleRouteDetails> {
    const {
      vehicle,
      trail,
      tripId,
      rawRouteId,
      tuEntry,
      matchedExactTrip,
      tripMeta,
      routeMeta,
      staticStops,
      stops,
      agencyTimezone,
      feedId,
    } = params;
    let shape = params.shape;
    const effectiveRouteId = tripMeta?.routeId || tuEntry?.routeId || rawRouteId;

    const allStops: RouteStopInfo[] = [];
    const now = Date.now();
    const dayInfo = getZonedDayInfo(agencyTimezone, now);

    const rtByStopId = new Map<
      string,
      NonNullable<typeof tuEntry>['stopUpdates'][number]
    >();
    const rtBySeq = new Map<
      number,
      NonNullable<typeof tuEntry>['stopUpdates'][number]
    >();
    if (tuEntry) {
      for (const stu of tuEntry.stopUpdates) {
        if (!rtByStopId.has(stu.stopId)) rtByStopId.set(stu.stopId, stu);
        if (stu.sequence !== undefined) rtBySeq.set(stu.sequence, stu);
      }
    }

    if (staticStops.length >= 2) {
      for (const st of staticStops) {
        const stopMeta = stops.get(st.stopId);
        if (!stopMeta) continue;
        const rt = rtBySeq.get(st.sequence) ?? rtByStopId.get(st.stopId);
        const realTimeMs = rt?.arrivalTimeMs;
        const effectiveDelay = rt?.delaySec ?? tuEntry?.delaySec;
        const scheduledTimeMs =
          st.arrivalSec !== undefined
            ? (() => {
                const baseMidnight =
                  st.arrivalSec >= 86_400 &&
                  Math.abs(dayInfo.yesterdayMidnightEpochMs + st.arrivalSec * 1000 - now) <
                    Math.abs(dayInfo.midnightEpochMs + st.arrivalSec * 1000 - now)
                    ? dayInfo.yesterdayMidnightEpochMs
                    : dayInfo.midnightEpochMs;
                return baseMidnight + st.arrivalSec * 1000;
              })()
            : realTimeMs !== undefined && typeof effectiveDelay === 'number'
              ? realTimeMs - effectiveDelay * 1000
              : undefined;

        allStops.push({
          id: st.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: st.sequence,
          arrivalTimeMs: realTimeMs ?? scheduledTimeMs,
          scheduledTimeMs,
          realTimeMs:
            realTimeMs ??
            (typeof effectiveDelay === 'number' && scheduledTimeMs !== undefined
              ? scheduledTimeMs + effectiveDelay * 1000
              : undefined),
          delaySec: effectiveDelay,
        });
      }
    } else if (tuEntry && tuEntry.stopUpdates.length > 0) {
      for (const stu of tuEntry.stopUpdates) {
        const stopMeta = stops.get(stu.stopId);
        if (!stopMeta) continue;
        const realTimeMs = stu.arrivalTimeMs;
        const effectiveDelay = stu.delaySec ?? tuEntry.delaySec;
        const scheduledTimeMs =
          realTimeMs !== undefined && typeof effectiveDelay === 'number'
            ? realTimeMs - effectiveDelay * 1000
            : undefined;
        allStops.push({
          id: stu.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: stu.sequence,
          arrivalTimeMs: realTimeMs,
          scheduledTimeMs,
          realTimeMs,
          delaySec: effectiveDelay,
        });
      }
    } else if (vehicle.meta?.stopId) {
      const singleStop = stops.get(vehicle.meta.stopId);
      if (singleStop) {
        allStops.push({
          id: vehicle.meta.stopId,
          code: singleStop.code,
          name: singleStop.name,
          lat: singleStop.lat,
          lon: singleStop.lon,
          sequence: vehicle.meta.stopSequence,
          isNext: true,
        });
      }
    }

    let nextIdx = -1;
    if (allStops.length > 0) {
      if (vehicle.meta?.stopId) {
        nextIdx = allStops.findIndex((s) => s.id === vehicle.meta?.stopId);
      }
      if (
        nextIdx === -1 &&
        vehicle.meta?.stopSequence !== undefined &&
        vehicle.meta.stopSequence > 0
      ) {
        nextIdx = allStops.findIndex(
          (s) => s.sequence !== undefined && s.sequence >= vehicle.meta!.stopSequence!,
        );
      }
      if (nextIdx === -1 && matchedExactTrip) {
        nextIdx = allStops.findIndex(
          (s) => s.arrivalTimeMs !== undefined && s.arrivalTimeMs >= now - 30_000,
        );
      }
      if (nextIdx === -1) {
        let bestIdx = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < allStops.length; i++) {
          const d = haversineDistanceMeters(
            vehicle.lat,
            vehicle.lon,
            allStops[i].lat,
            allStops[i].lon,
          );
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        nextIdx = bestDist > 60 && bestIdx + 1 < allStops.length ? bestIdx + 1 : bestIdx;
      }

      const hasLiveStopTimes = Boolean(tuEntry?.stopUpdates.some((stu) => stu.arrivalTimeMs !== undefined));
      const lastStopTimeMs =
        allStops[allStops.length - 1]?.realTimeMs ?? allStops[allStops.length - 1]?.scheduledTimeMs;
      const firstStopTimeMs = allStops[0]?.realTimeMs ?? allStops[0]?.scheduledTimeMs;
      const anchorStop = allStops[Math.max(0, nextIdx)];
      const anchorMs = anchorStop?.scheduledTimeMs ?? anchorStop?.arrivalTimeMs;
      const isStaleFallbackSchedule =
        !hasLiveStopTimes &&
        anchorMs !== undefined &&
        ((!matchedExactTrip && Math.abs(anchorMs - now) > 12 * 60_000) ||
          (lastStopTimeMs !== undefined && lastStopTimeMs < now - 15 * 60_000) ||
          (firstStopTimeMs !== undefined && firstStopTimeMs > now + 3 * 3600_000));

      if (isStaleFallbackSchedule && anchorMs !== undefined) {
        const shiftMs = now + 60_000 - anchorMs;
        for (const s of allStops) {
          if (s.scheduledTimeMs !== undefined) s.scheduledTimeMs += shiftMs;
          if (s.realTimeMs !== undefined) s.realTimeMs += shiftMs;
          if (s.arrivalTimeMs !== undefined) s.arrivalTimeMs += shiftMs;
        }
      }

      allStops.forEach((s, i) => {
        s.isPassed = i < nextIdx;
        s.isNext = i === nextIdx;
      });
    }

    const alertsPromise1 = raceWithTimeout(
      this.infomobility.getAlertsForService(
        {
          feedId,
          line: routeMeta?.shortName || vehicle.meta?.routeId || vehicle.callsign,
          operator: vehicle.meta?.operator,
          city: vehicle.meta?.city,
          vehicleType: vehicle.type,
        },
        5,
      ),
      950,
      [],
    );

    let vtStatus1: Awaited<ReturnType<ViaggiatrenoService['getTrainStatusByNumber']>> = null;
    const isVtEligible1 =
      this.feedsById.get(feedId)?.country === 'IT' ||
      feedId.startsWith('italia-') ||
      feedId === 'lombardia-trenord' ||
      allStops.some((s) => isCoordInItaly(s.lat, s.lon));
    if (this.allowViaggiatreno && isVtEligible1 && vehicle.type === 'train' && allStops.length > 0) {
      const trainNum = extractRailTrainNumberStructured({
        callsign: vehicle.callsign,
        line: routeMeta?.shortName,
        tripId: tripId || vehicle.meta?.tripId,
      });
      if (trainNum) {
        try {
          vtStatus1 = await raceWithTimeout(
            this.viaggiatreno.getTrainStatusByNumber(trainNum, allStops[0]?.name),
            2_500,
            null,
          );
          if (vtStatus1) {
            const applied = this.applyViaggiatrenoEnrichment(allStops, shape, nextIdx, vtStatus1);
            if (applied.matched) {
              nextIdx = applied.nextIdx;
            } else {
              vtStatus1 = null;
            }
          }
        } catch {
          // ignore VT errors
        }
      }
    }

    shape = await this.resolveDetailedNetworkShape({
      baseShape: shape,
      vehicleType: vehicle.type,
      feedId,
      routeKey: `${effectiveRouteId || tripId || vehicle.id}`,
      allStops,
      nextIdx,
      livePos:
        Number.isFinite(vehicle.lat) && Number.isFinite(vehicle.lon)
          ? { lat: vehicle.lat, lon: vehicle.lon }
          : undefined,
    });

    const nextStop = nextIdx >= 0 ? allStops[nextIdx] : undefined;
    const delaySec = vtStatus1?.delaySec ?? nextStop?.delaySec ?? tuEntry?.delaySec;
    this.backfillStopTimes(allStops, delaySec);

    const effectiveNextIdx = nextIdx >= 0 ? nextIdx : allStops.length > 0 ? 0 : -1;
    const previousStops = effectiveNextIdx > 0 ? allStops.slice(0, effectiveNextIdx) : [];
    const upcomingStops = effectiveNextIdx >= 0 ? allStops.slice(effectiveNextIdx) : [];
    const lastStop = allStops.length > 0 ? allStops[allStops.length - 1] : undefined;

    let destination = vtStatus1?.destination?.trim() || tripMeta?.headsign?.trim() || '';
    if (!destination && lastStop) {
      destination = lastStop.name;
    }
    if (!destination && routeMeta?.longName) {
      const parts = routeMeta.longName.split(/\s*[-–→/]\s*/).filter(Boolean);
      destination = parts.length > 1 ? parts[parts.length - 1] : routeMeta.longName;
    }

    const serviceAlerts1 = await alertsPromise1;

    return {
      vehicleId: vehicle.id,
      routeShortName: routeMeta?.shortName || vehicle.meta?.routeId,
      routeLongName: routeMeta?.longName || undefined,
      destination: destination || undefined,
      nextStop,
      previousStops,
      upcomingStops,
      allStops,
      shape,
      trail,
      delaySec,
      isCancelled: Boolean(tuEntry?.isCancelled || vtStatus1?.cancelled) || undefined,
      lastDetectedStopName: vtStatus1?.lastDetectedStopName,
      lastDetectedTimeMs: vtStatus1?.lastDetectedTimeMs,
      officialNotice: vtStatus1?.officialNotice,
      anomalyType: vtStatus1?.anomalyType,
      viaggiatrenoUrl: vtStatus1?.viaggiatrenoUrl,
      smartCaringNotices: vtStatus1?.smartCaringNotices,
      serviceAlerts: serviceAlerts1.length > 0 ? serviceAlerts1 : undefined,
      source: shape.length > 0 || allStops.length > 0 || Boolean(destination) ? 'gtfs' : 'trail',
    };
  }

  private async resolveGtfsRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
    idx: CompactGtfsIndex,
    tuFeed: CachedTripUpdatesFeed | null,
    feedId: string,
    feedCfg?: TransitFeedConfig,
  ): Promise<VehicleRouteDetails> {
    const tripId = vehicle.meta?.tripId || '';
    const rawRouteId = vehicle.meta?.rawRouteId || vehicle.meta?.routeId || '';
    const shortUpper = (vehicle.meta?.routeId || rawRouteId).trim().toUpperCase();
    const strippedRouteId =
      rawRouteId.endsWith('U') && rawRouteId.length > 1 ? rawRouteId.slice(0, -1) : rawRouteId;
    const strippedShort =
      shortUpper.endsWith('U') && shortUpper.length > 1 ? shortUpper.slice(0, -1) : shortUpper;
    const dirId = vehicle.meta?.directionId ?? 0;

    const rawVid = vehicle.meta?.vehicleRawId || '';
    const tuEntry =
      (tripId && tuFeed?.byTripId.get(tripId)) ||
      (rawVid && tuFeed?.byVehicleId.get(rawVid)) ||
      undefined;
    const tuRoute = tuEntry?.routeId || '';

    const exactTripMeta = tripId ? idx.trips.get(tripId) : undefined;
    const matchedExactTrip = Boolean(exactTripMeta);
    const tripMeta =
      exactTripMeta ||
      (rawRouteId ? idx.routeFallbackTrips.get(`${rawRouteId}:${dirId}`) : undefined) ||
      (rawRouteId ? idx.routeFallbackTrips.get(rawRouteId) : undefined) ||
      (strippedRouteId ? idx.routeFallbackTrips.get(`${strippedRouteId}:${dirId}`) : undefined) ||
      (strippedRouteId ? idx.routeFallbackTrips.get(strippedRouteId) : undefined) ||
      (tuRoute ? idx.routeFallbackTrips.get(`${tuRoute}:${dirId}`) : undefined) ||
      (tuRoute ? idx.routeFallbackTrips.get(tuRoute) : undefined) ||
      (shortUpper ? idx.routeFallbackTrips.get(`sn:${shortUpper}:${dirId}`) : undefined) ||
      (shortUpper ? idx.routeFallbackTrips.get(`sn:${shortUpper}`) : undefined) ||
      (strippedShort ? idx.routeFallbackTrips.get(`sn:${strippedShort}:${dirId}`) : undefined) ||
      (strippedShort ? idx.routeFallbackTrips.get(`sn:${strippedShort}`) : undefined);

    const effectiveRouteId = tripMeta?.routeId || tuRoute || rawRouteId;
    const routeMeta = effectiveRouteId ? idx.routes.get(effectiveRouteId) : undefined;

    let shape: Array<[number, number]> = [];
    if (tripMeta?.shapeId) {
      const flat = idx.shapes.get(tripMeta.shapeId);
      if (flat) {
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
      }
    }

    const allStops: RouteStopInfo[] = [];
    const now = Date.now();
    const dayInfo = getZonedDayInfo(idx.agencyTimezone, now);
    const resolvedTripId = tripId || tuEntry?.tripId || '';

    // Merge static stop_times.txt with GTFS-RT stop updates so BOTH all passed stops and all upcoming stops are complete
    const rtByStopId = new Map<string, (typeof tuEntry extends undefined ? never : NonNullable<typeof tuEntry>['stopUpdates'][number])>();
    const rtBySeq = new Map<number, (typeof tuEntry extends undefined ? never : NonNullable<typeof tuEntry>['stopUpdates'][number])>();
    if (tuEntry) {
      for (const stu of tuEntry.stopUpdates) {
        if (!rtByStopId.has(stu.stopId)) rtByStopId.set(stu.stopId, stu);
        if (stu.sequence !== undefined) rtBySeq.set(stu.sequence, stu);
      }
    }

    const shouldLoadStaticStops =
      Boolean(resolvedTripId || tripMeta?.tripId) &&
      Boolean(feedCfg?.staticGtfsUrl) &&
      !feedCfg?.staticGtfsUrl?.startsWith('http://localhost');

    let staticStops =
      shouldLoadStaticStops && feedCfg && resolvedTripId
        ? await this.loadTripStopTimes(feedCfg, resolvedTripId)
        : [];
    if (
      staticStops.length === 0 &&
      shouldLoadStaticStops &&
      feedCfg &&
      tripMeta?.tripId &&
      tripMeta.tripId !== resolvedTripId
    ) {
      staticStops = await this.loadTripStopTimes(feedCfg, tripMeta.tripId);
    }

    if (staticStops.length >= 2) {
      for (const st of staticStops) {
        const stopMeta = idx.stops.get(st.stopId);
        if (!stopMeta) continue;
        const rt = rtBySeq.get(st.sequence) ?? rtByStopId.get(st.stopId);
        const realTimeMs = rt?.arrivalTimeMs;
        const effectiveDelay = rt?.delaySec ?? tuEntry?.delaySec;
        const scheduledTimeMs =
          st.arrivalSec !== undefined
            ? (() => {
                const baseMidnight =
                  st.arrivalSec >= 86_400 &&
                  Math.abs(dayInfo.yesterdayMidnightEpochMs + st.arrivalSec * 1000 - now) <
                    Math.abs(dayInfo.midnightEpochMs + st.arrivalSec * 1000 - now)
                    ? dayInfo.yesterdayMidnightEpochMs
                    : dayInfo.midnightEpochMs;
                return baseMidnight + st.arrivalSec * 1000;
              })()
            : realTimeMs !== undefined && typeof effectiveDelay === 'number'
              ? realTimeMs - effectiveDelay * 1000
              : undefined;

        allStops.push({
          id: st.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: st.sequence,
          arrivalTimeMs: realTimeMs ?? scheduledTimeMs,
          scheduledTimeMs,
          realTimeMs: realTimeMs ?? (typeof effectiveDelay === 'number' && scheduledTimeMs !== undefined ? scheduledTimeMs + effectiveDelay * 1000 : undefined),
          delaySec: effectiveDelay,
        });
      }
    } else if (tuEntry && tuEntry.stopUpdates.length > 0) {
      for (const stu of tuEntry.stopUpdates) {
        const stopMeta = idx.stops.get(stu.stopId);
        if (!stopMeta) continue;
        const realTimeMs = stu.arrivalTimeMs;
        const effectiveDelay = stu.delaySec ?? tuEntry.delaySec;
        const scheduledTimeMs =
          realTimeMs !== undefined && typeof effectiveDelay === 'number'
            ? realTimeMs - effectiveDelay * 1000
            : undefined;
        allStops.push({
          id: stu.stopId,
          code: stopMeta.code,
          name: stopMeta.name,
          lat: stopMeta.lat,
          lon: stopMeta.lon,
          sequence: stu.sequence,
          arrivalTimeMs: realTimeMs,
          scheduledTimeMs,
          realTimeMs,
          delaySec: effectiveDelay,
        });
      }
    } else if (vehicle.meta?.stopId) {
      const singleStop = idx.stops.get(vehicle.meta.stopId);
      if (singleStop) {
        allStops.push({
          id: vehicle.meta.stopId,
          code: singleStop.code,
          name: singleStop.name,
          lat: singleStop.lat,
          lon: singleStop.lon,
          sequence: vehicle.meta.stopSequence,
          isNext: true,
        });
      }
    }

    let nextIdx = -1;
    if (allStops.length > 0) {
      if (vehicle.meta?.stopId) {
        nextIdx = allStops.findIndex((s) => s.id === vehicle.meta?.stopId);
      }
      if (
        nextIdx === -1 &&
        vehicle.meta?.stopSequence !== undefined &&
        vehicle.meta.stopSequence > 0
      ) {
        nextIdx = allStops.findIndex(
          (s) => s.sequence !== undefined && s.sequence >= vehicle.meta!.stopSequence!,
        );
      }
      if (nextIdx === -1 && matchedExactTrip) {
        nextIdx = allStops.findIndex(
          (s) => s.arrivalTimeMs !== undefined && s.arrivalTimeMs >= now - 30_000,
        );
      }
      if (nextIdx === -1) {
        let bestIdx = 0;
        let bestDist = Number.POSITIVE_INFINITY;
        for (let i = 0; i < allStops.length; i++) {
          const d = haversineDistanceMeters(
            vehicle.lat,
            vehicle.lon,
            allStops[i].lat,
            allStops[i].lon,
          );
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
        nextIdx = bestDist > 60 && bestIdx + 1 < allStops.length ? bestIdx + 1 : bestIdx;
      }

      // Align stale/fallback static schedules with current clock while preserving inter-stop run times
      const hasLiveStopTimes = Boolean(tuEntry?.stopUpdates.some((stu) => stu.arrivalTimeMs !== undefined));
      const lastStopTimeMs =
        allStops[allStops.length - 1]?.realTimeMs ?? allStops[allStops.length - 1]?.scheduledTimeMs;
      const firstStopTimeMs = allStops[0]?.realTimeMs ?? allStops[0]?.scheduledTimeMs;
      const anchorStop = allStops[Math.max(0, nextIdx)];
      const anchorMs = anchorStop?.scheduledTimeMs ?? anchorStop?.arrivalTimeMs;
      const isStaleFallbackSchedule =
        !hasLiveStopTimes &&
        anchorMs !== undefined &&
        ((!matchedExactTrip && Math.abs(anchorMs - now) > 12 * 60_000) ||
          (lastStopTimeMs !== undefined && lastStopTimeMs < now - 15 * 60_000) ||
          (firstStopTimeMs !== undefined && firstStopTimeMs > now + 3 * 3600_000));

      if (isStaleFallbackSchedule && anchorMs !== undefined) {
        const shiftMs = now + 60_000 - anchorMs;
        for (const s of allStops) {
          if (s.scheduledTimeMs !== undefined) s.scheduledTimeMs += shiftMs;
          if (s.realTimeMs !== undefined) s.realTimeMs += shiftMs;
          if (s.arrivalTimeMs !== undefined) s.arrivalTimeMs += shiftMs;
        }
      }

      allStops.forEach((s, i) => {
        s.isPassed = i < nextIdx;
        s.isNext = i === nextIdx;
      });
    }

    let vtStatus2: Awaited<ReturnType<ViaggiatrenoService['getTrainStatusByNumber']>> = null;
    const isVtEligible2 =
      feedCfg?.country === 'IT' ||
      feedId.startsWith('italia-') ||
      feedId === 'lombardia-trenord' ||
      allStops.some((s) => isCoordInItaly(s.lat, s.lon));
    if (this.allowViaggiatreno && isVtEligible2 && vehicle.type === 'train' && allStops.length > 0) {
      const trainNum = extractRailTrainNumberStructured({
        callsign: vehicle.callsign,
        line: routeMeta?.shortName,
        tripId: tripId || vehicle.meta?.tripId,
      });
      if (trainNum) {
        try {
          vtStatus2 = await raceWithTimeout(
            this.viaggiatreno.getTrainStatusByNumber(trainNum, allStops[0]?.name),
            2_500,
            null,
          );
          if (vtStatus2) {
            const applied = this.applyViaggiatrenoEnrichment(allStops, shape, nextIdx, vtStatus2);
            if (applied.matched) {
              nextIdx = applied.nextIdx;
            } else {
              vtStatus2 = null;
            }
          }
        } catch {
          // ignore VT errors
        }
      }
    }

    shape = await this.resolveDetailedNetworkShape({
      baseShape: shape,
      vehicleType: vehicle.type,
      feedId,
      routeKey: `${effectiveRouteId || tripId || vehicle.id}`,
      allStops,
      nextIdx,
      livePos:
        Number.isFinite(vehicle.lat) && Number.isFinite(vehicle.lon)
          ? { lat: vehicle.lat, lon: vehicle.lon }
          : undefined,
    });

    const nextStop = nextIdx >= 0 ? allStops[nextIdx] : undefined;
    const delaySec = vtStatus2?.delaySec ?? nextStop?.delaySec ?? tuEntry?.delaySec;
    this.backfillStopTimes(allStops, delaySec);

    const previousStops = nextIdx > 0 ? allStops.slice(0, nextIdx) : [];
    const upcomingStops = nextIdx >= 0 ? allStops.slice(nextIdx) : [];
    const lastStop = allStops.length > 0 ? allStops[allStops.length - 1] : undefined;

    let destination = vtStatus2?.destination?.trim() || tripMeta?.headsign?.trim() || '';
    if (!destination && lastStop) {
      destination = lastStop.name;
    }
    if (!destination && routeMeta?.longName) {
      const parts = routeMeta.longName.split(/\s*[-–→/]\s*/).filter(Boolean);
      destination = parts.length > 1 ? parts[parts.length - 1] : routeMeta.longName;
    }

    const serviceAlerts2 = await raceWithTimeout(
      this.infomobility.getAlertsForService(
        {
          feedId,
          line: routeMeta?.shortName || vehicle.meta?.routeId || vehicle.callsign,
          operator: vehicle.meta?.operator || feedCfg?.operator,
          city: vehicle.meta?.city || feedCfg?.city,
          vehicleType: vehicle.type,
        },
        5,
      ),
      800,
      [],
    );

    return {
      vehicleId: vehicle.id,
      routeShortName: routeMeta?.shortName || vehicle.meta?.routeId,
      routeLongName: routeMeta?.longName || undefined,
      destination: destination || undefined,
      nextStop,
      previousStops,
      upcomingStops,
      allStops,
      shape,
      trail,
      delaySec,
      isCancelled: Boolean(tuEntry?.isCancelled || vtStatus2?.cancelled) || undefined,
      lastDetectedStopName: vtStatus2?.lastDetectedStopName,
      lastDetectedTimeMs: vtStatus2?.lastDetectedTimeMs,
      officialNotice: vtStatus2?.officialNotice,
      anomalyType: vtStatus2?.anomalyType,
      viaggiatrenoUrl: vtStatus2?.viaggiatrenoUrl,
      smartCaringNotices: vtStatus2?.smartCaringNotices,
      serviceAlerts: serviceAlerts2.length > 0 ? serviceAlerts2 : undefined,
      source: shape.length > 0 || allStops.length > 0 || Boolean(destination) ? 'gtfs' : 'trail',
    };
  }

  private async ensureDiskStopTimes(feedCfg: TransitFeedConfig): Promise<boolean> {
    if (
      !this.diskCache.enabled ||
      !feedCfg.staticGtfsUrl ||
      feedCfg.staticGtfsUrl.startsWith('http://localhost')
    ) {
      return false;
    }
    return this.diskCache.ensureStopTimesIndexed(
      feedCfg.id,
      feedCfg.staticGtfsUrl,
      feedCfg.headers ?? {},
    );
  }

  private async loadTripStopTimes(
    feedCfg: TransitFeedConfig,
    tripId: string,
  ): Promise<StaticStopTimeEntry[]> {
    if (!feedCfg.staticGtfsUrl || !tripId) return [];
    const cacheKey = `${feedCfg.id}:${tripId}`;
    const cached = this.tripStopTimesCache.get(cacheKey);
    if (cached) return cached;

    const existing = this.inFlightStopTimes.get(cacheKey);
    if (existing) return existing;

    const promise = (async () => {
      try {
        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedCfg.id, feedCfg.staticGtfsUrl)) {
          let sqlRows = this.sqliteStore.getTripStopTimes(feedCfg.id, tripId);
          if (!sqlRows) {
            const indexedInTime = await raceWithTimeout(
              this.sqliteStore.ensureStopTimesIndexed(
                feedCfg.id,
                feedCfg.staticGtfsUrl!,
                feedCfg.headers ?? {},
              ),
              3_500,
              false,
            );
            if (indexedInTime) {
              sqlRows = this.sqliteStore.getTripStopTimes(feedCfg.id, tripId);
            } else {
              return [];
            }
          }
          if (sqlRows) {
            if (sqlRows.length > 0) {
              setBoundedLru(this.tripStopTimesCache, cacheKey, sqlRows, 5000);
            }
            return sqlRows;
          }
        }

        if (this.diskCache.enabled) {
          let diskRows = await this.diskCache.lookupTripStops(feedCfg.id, tripId);
          if (!diskRows) {
            const indexTask = this.ensureDiskStopTimes(feedCfg);
            const indexedInTime = await Promise.race([
              indexTask,
              new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_800)),
            ]);
            if (indexedInTime) {
              diskRows = await this.diskCache.lookupTripStops(feedCfg.id, tripId);
            } else {
              // Indexing continues in background; return immediately so route polyline & RT stops render fast
              return [];
            }
          }
          if (diskRows) {
            if (diskRows.length > 0) {
              setBoundedLru(this.tripStopTimesCache, cacheKey, diskRows, 5000);
            }
            return diskRows;
          }
        }

        let tripCol = -1;
        let stopCol = -1;
        let seqCol = -1;
        let arrCol = -1;
        let depCol = -1;
        const rows: StaticStopTimeEntry[] = [];
        let seenTarget = false;
        let prevSampleTrip = '';
        let sameTripPairs = 0;
        let diffTripPairs = 0;

        await streamZipEntryLines(
          feedCfg.staticGtfsUrl!,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const headers = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = headers.indexOf('trip_id');
              stopCol = headers.indexOf('stop_id');
              seqCol = headers.indexOf('stop_sequence');
              arrCol = headers.indexOf('arrival_time');
              depCol = headers.indexOf('departure_time');
              return tripCol >= 0 && stopCol >= 0;
            }
            // Detect whether stop_times.txt is grouped by trip_id (standard) vs sorted by stop_id (e.g. GTT Torino)
            if (lineIdx <= 300) {
              const sampleCols = parseCsvLine(line);
              const sampleTrip = (sampleCols[tripCol] || '').trim();
              if (prevSampleTrip) {
                if (sampleTrip === prevSampleTrip) sameTripPairs++;
                else diffTripPairs++;
              }
              prevSampleTrip = sampleTrip;
            }
            const isGroupedByTrip = lineIdx > 250 && sameTripPairs > diffTripPairs;
            // Fast raw substring check before expensive CSV tokenization
            if (!line.includes(tripId)) {
              if (seenTarget && isGroupedByTrip) return false;
              return;
            }
            const cols = parseCsvLine(line);
            if ((cols[tripCol] || '').trim() !== tripId) {
              if (seenTarget && isGroupedByTrip) return false;
              return;
            }
            seenTarget = true;
            const stopId = (cols[stopCol] || '').trim();
            if (!stopId) return;
            const sequence = Number(cols[seqCol] || rows.length + 1);
            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            const arrivalSec = rawTime ? parseGtfsClockToSeconds(rawTime) : undefined;
            rows.push({ stopId, sequence, arrivalSec });
          },
          feedCfg.headers ?? {},
          18_000,
        );

        rows.sort((a, b) => a.sequence - b.sequence);
        if (rows.length > 0) {
          setBoundedLru(this.tripStopTimesCache, cacheKey, rows, 5000);
        }
        return rows;
      } catch {
        return [];
      } finally {
        this.inFlightStopTimes.delete(cacheKey);
      }
    })();

    this.inFlightStopTimes.set(cacheKey, promise);
    return promise;
  }

  /**
   * Streams stop_times.txt once for a batch of trip_ids and caches each trip's stops in `tripStopTimesCache`.
   */
  private async loadBatchTripStopTimes(
    feedCfg: TransitFeedConfig,
    tripIds: Set<string>,
  ): Promise<Map<string, StaticStopTimeEntry[]>> {
    const result = new Map<string, StaticStopTimeEntry[]>();
    if (!feedCfg.staticGtfsUrl || tripIds.size === 0) return result;

    const missing = new Set<string>();
    const inflightWait: Array<Promise<void>> = [];
    const tripProv = this.scheduledTripProviders.get(feedCfg.id);
    for (const tid of tripIds) {
      const cacheKey = `${feedCfg.id}:${tid}`;
      const cached = this.tripStopTimesCache.get(cacheKey);
      if (cached) {
        result.set(tid, cached);
        continue;
      }
      if (tripProv) {
        const synth = tripProv(tid, feedCfg.id);
        if (synth && synth.length > 0) {
          setBoundedLru(this.tripStopTimesCache, cacheKey, synth, 5000);
          result.set(tid, synth);
          continue;
        }
      }
      const existing = this.inFlightStopTimes.get(cacheKey);
      if (existing) {
        inflightWait.push(
          existing.then((rows) => {
            if (rows.length > 0) result.set(tid, rows);
          }),
        );
      } else {
        missing.add(tid);
      }
    }
    if (inflightWait.length > 0) await Promise.all(inflightWait);
    if (missing.size === 0) return result;

    if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedCfg.id, feedCfg.staticGtfsUrl)) {
      let sqlMap = this.sqliteStore.getBatchTripStopTimes(feedCfg.id, missing);
      if (!sqlMap) {
        const indexedInTime = await raceWithTimeout(
          this.sqliteStore.ensureStopTimesIndexed(
            feedCfg.id,
            feedCfg.staticGtfsUrl!,
            feedCfg.headers ?? {},
          ),
          3_500,
          false,
        );
        if (indexedInTime) {
          sqlMap = this.sqliteStore.getBatchTripStopTimes(feedCfg.id, missing);
        } else {
          return result;
        }
      }
      if (sqlMap) {
        for (const [tid, rows] of sqlMap) {
          if (rows.length > 0) {
            setBoundedLru(this.tripStopTimesCache, `${feedCfg.id}:${tid}`, rows, 5000);
            result.set(tid, rows);
          }
        }
        return result;
      }
    }

    if (this.diskCache.enabled) {
      let diskMap = await this.diskCache.lookupBatchTripStops(feedCfg.id, missing);
      if (!diskMap) {
        const indexTask = this.ensureDiskStopTimes(feedCfg);
        const indexedInTime = await Promise.race([
          indexTask,
          new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1_800)),
        ]);
        if (indexedInTime) {
          diskMap = await this.diskCache.lookupBatchTripStops(feedCfg.id, missing);
        } else {
          return result;
        }
      }
      if (diskMap) {
        for (const [tid, rows] of diskMap) {
          if (rows.length > 0) {
            setBoundedLru(this.tripStopTimesCache, `${feedCfg.id}:${tid}`, rows, 5000);
            result.set(tid, rows);
          }
        }
        return result;
      }
    }

    if (missing.size === 1) {
      const onlyTid = Array.from(missing)[0];
      const rows = await this.loadTripStopTimes(feedCfg, onlyTid);
      if (rows.length > 0) result.set(onlyTid, rows);
      return result;
    }

    try {
      let tripCol = -1;
      let stopCol = -1;
      let seqCol = -1;
      let arrCol = -1;
      let depCol = -1;
      const missingArr = Array.from(missing);
      const rowsByTrip = new Map<string, StaticStopTimeEntry[]>();

      await streamZipEntryLines(
        feedCfg.staticGtfsUrl,
        'stop_times.txt',
        (line, lineIdx) => {
          if (lineIdx === 0) {
            const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
            const headers = parseCsvLine(cleaned).map((h) => h.trim());
            tripCol = headers.indexOf('trip_id');
            stopCol = headers.indexOf('stop_id');
            seqCol = headers.indexOf('stop_sequence');
            arrCol = headers.indexOf('arrival_time');
            depCol = headers.indexOf('departure_time');
            return tripCol >= 0 && stopCol >= 0;
          }
          let maybeHit = false;
          for (let i = 0; i < missingArr.length; i++) {
            if (line.includes(missingArr[i])) {
              maybeHit = true;
              break;
            }
          }
          if (!maybeHit) return;

          const cols = parseCsvLine(line);
          const tid = (cols[tripCol] || '').trim();
          if (!missing.has(tid)) return;
          const stopId = (cols[stopCol] || '').trim();
          if (!stopId) return;

          let list = rowsByTrip.get(tid);
          if (!list) {
            list = [];
            rowsByTrip.set(tid, list);
          }
          const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
          list.push({
            stopId,
            sequence: Number(cols[seqCol] || list.length + 1),
            arrivalSec: rawTime ? parseGtfsClockToSeconds(rawTime) : undefined,
          });
        },
        feedCfg.headers ?? {},
        18_000,
      );

      for (const [tid, rows] of rowsByTrip) {
        rows.sort((a, b) => a.sequence - b.sequence);
        if (rows.length > 0) {
          setBoundedLru(this.tripStopTimesCache, `${feedCfg.id}:${tid}`, rows, 5000);
          result.set(tid, rows);
        }
      }
    } catch {
      // Partial or skipped batch static lookup falls back to GTFS-RT stop updates
    }
    return result;
  }

  /**
   * Streams stop_times.txt once for a set of stop_ids (cached in a bounded LRU map)
   * so stop arrival boards always get scheduled times even when GTFS-RT omits timestamps.
   */
  private async loadStaticStopTimesForStops(
    feedCfg: TransitFeedConfig,
    stopIds: Set<string>,
  ): Promise<Map<string, Map<string, StaticStopArrivalEntry>>> {
    const result = new Map<string, Map<string, StaticStopArrivalEntry>>();
    if (!feedCfg.staticGtfsUrl || stopIds.size === 0) return result;

    const now = Date.now();
    const missing = new Set<string>();
    for (const sid of stopIds) {
      const key = `${feedCfg.id}:${sid}`;
      const cached = this.stopScheduleCache.get(key);
      if (cached && now - cached.createdAt < STATIC_TTL_MS) {
        result.set(sid, cached.byTrip);
      } else {
        missing.add(sid);
      }
    }
    if (missing.size === 0) return result;

    const flightKey = `${feedCfg.id}:${Array.from(missing).sort().join(',')}`;
    const existing = this.inFlightStopSchedule.get(flightKey);
    if (existing) {
      const resolved = await existing;
      for (const [sid, map] of resolved) result.set(sid, map);
      return result;
    }

    const promise = (async () => {
      const fetched = new Map<string, Map<string, StaticStopArrivalEntry>>();
      for (const sid of missing) fetched.set(sid, new Map<string, StaticStopArrivalEntry>());

      try {
        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedCfg.id, feedCfg.staticGtfsUrl)) {
          let sqlArrivals = this.sqliteStore.getStopsArrivals(feedCfg.id, missing);
          if (!sqlArrivals) {
            const indexedInTime = await raceWithTimeout(
              this.sqliteStore.ensureStopTimesIndexed(
                feedCfg.id,
                feedCfg.staticGtfsUrl!,
                feedCfg.headers ?? {},
              ),
              3_500,
              false,
            );
            if (indexedInTime) {
              sqlArrivals = this.sqliteStore.getStopsArrivals(feedCfg.id, missing);
            } else {
              return fetched;
            }
          }
          if (sqlArrivals) {
            for (const [sid, byTrip] of sqlArrivals) {
              fetched.set(sid, byTrip);
              if (byTrip.size > 0) {
                setBoundedLru(
                  this.stopScheduleCache,
                  `${feedCfg.id}:${sid}`,
                  { createdAt: Date.now(), byTrip },
                  300,
                );
              }
            }
            return fetched;
          }
        }

        if (this.diskCache.enabled) {
          let diskArrivals = await this.diskCache.lookupStopsArrivals(feedCfg.id, missing);
          if (!diskArrivals) {
            const indexTask = this.ensureDiskStopTimes(feedCfg);
            const indexedInTime = await Promise.race([
              indexTask,
              new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_500)),
            ]);
            if (indexedInTime) {
              diskArrivals = await this.diskCache.lookupStopsArrivals(feedCfg.id, missing);
            } else {
              return fetched;
            }
          }
          if (diskArrivals) {
            for (const [sid, byTrip] of diskArrivals) {
              fetched.set(sid, byTrip);
              if (byTrip.size > 0) {
                setBoundedLru(
                  this.stopScheduleCache,
                  `${feedCfg.id}:${sid}`,
                  { createdAt: Date.now(), byTrip },
                  300,
                );
              }
            }
            return fetched;
          }
        }

        let tripCol = -1;
        let stopCol = -1;
        let arrCol = -1;
        let depCol = -1;
        let seqCol = -1;
        const missingArr = Array.from(missing);

        await streamZipEntryLines(
          feedCfg.staticGtfsUrl!,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const headers = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = headers.indexOf('trip_id');
              stopCol = headers.indexOf('stop_id');
              arrCol = headers.indexOf('arrival_time');
              depCol = headers.indexOf('departure_time');
              seqCol = headers.indexOf('stop_sequence');
              return tripCol >= 0 && stopCol >= 0;
            }

            // Quick substring check avoids expensive CSV tokenization on non-matching lines
            let maybeHit = false;
            for (let i = 0; i < missingArr.length; i++) {
              if (line.includes(missingArr[i])) {
                maybeHit = true;
                break;
              }
            }
            if (!maybeHit) return;

            const cols = parseCsvLine(line);
            const sid = (cols[stopCol] || '').trim();
            const map = fetched.get(sid);
            if (!map) return;

            const tid = (cols[tripCol] || '').trim();
            if (!tid) return;

            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            const sec = rawTime ? parseGtfsClockToSeconds(rawTime) : undefined;
            if (sec !== undefined && !map.has(tid)) {
              const rawSeq = seqCol >= 0 ? Number(cols[seqCol]) : NaN;
              map.set(tid, {
                sec,
                seq: Number.isFinite(rawSeq) ? rawSeq : undefined,
              });
            }
          },
          feedCfg.headers ?? {},
          8_000,
        );

        for (const [sid, byTrip] of fetched) {
          if (byTrip.size > 0) {
            setBoundedLru(
              this.stopScheduleCache,
              `${feedCfg.id}:${sid}`,
              { createdAt: Date.now(), byTrip },
              300,
            );
          }
        }
      } catch {
        // Ignore transient stop_times errors cleanly
      } finally {
        this.inFlightStopSchedule.delete(flightKey);
      }
      return fetched;
    })();

    this.inFlightStopSchedule.set(flightKey, promise);
    const resolved = await promise;
    for (const [sid, map] of resolved) result.set(sid, map);
    return result;
  }

  private async loadStaticIndex(feedCfg: TransitFeedConfig): Promise<CompactGtfsIndex | null> {
    if (!feedCfg.staticGtfsUrl) return null;

    const existing = this.staticCache.get(feedCfg.id);
    const loadedAt = this.staticCacheLoadedAt.get(feedCfg.id) ?? existing?.createdAt ?? 0;
    if (existing && Date.now() - loadedAt < STATIC_TTL_MS) {
      setBoundedLru(this.staticCache, feedCfg.id, existing, this.maxStaticFeeds);
      return existing;
    }

    const inFlight = this.inFlightStatic.get(feedCfg.id);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedCfg.id, feedCfg.staticGtfsUrl)) {
          const lazyView = this.sqliteStore.createLazyIndexView(feedCfg.id, feedCfg.staticGtfsUrl);
          if (lazyView) {
            const overrides = this.stopTypeOverrides.get(feedCfg.id);
            if (overrides) {
              const metroIds = lazyView.metroStopIds ?? new Set<string>();
              for (const [stopId, vType] of overrides) {
                if (vType === 'metro') metroIds.add(stopId);
              }
              lazyView.metroStopIds = metroIds;
            }
            setBoundedLru(this.staticCache, feedCfg.id, lazyView, this.maxStaticFeeds);
            this.staticCacheLoadedAt.set(feedCfg.id, Date.now());
            const meta = this.sqliteStore.getMeta(feedCfg.id);
            if (!meta?.stopTimesReady || meta.needsHeal) {
              void this.sqliteStore.ensureStopTimesIndexed(
                feedCfg.id,
                feedCfg.staticGtfsUrl!,
                feedCfg.headers ?? {},
                Boolean(meta?.needsHeal),
              );
            }
            return lazyView;
          }
        }
        let index = await this.diskCache.loadCompiledIndex(
          feedCfg.id,
          feedCfg.staticGtfsUrl!,
          feedCfg.headers ?? {},
        );
        if (!index) {
          let files = await this.diskCache.loadStaticFiles(
            feedCfg.id,
            feedCfg.staticGtfsUrl!,
            STATIC_GTFS_FILES,
            feedCfg.headers ?? {},
          );
          if (!files) {
            files = await fetchSelectiveZipEntries(
              feedCfg.staticGtfsUrl!,
              STATIC_GTFS_FILES,
              feedCfg.headers ?? {},
              45_000,
            );
          }
          if (files.size === 0) return null;
          index = buildCompactGtfsIndex(files);
          await this.diskCache.saveCompiledIndex(
            feedCfg.id,
            feedCfg.staticGtfsUrl!,
            index,
            feedCfg.headers ?? {},
          );
        }
        const overrides = this.stopTypeOverrides.get(feedCfg.id);
        if (overrides) {
          const metroIds = index.metroStopIds ?? new Set<string>();
          for (const [stopId, vType] of overrides) {
            if (vType === 'metro') metroIds.add(stopId);
          }
          if (metroIds.size > 0) index.metroStopIds = metroIds;
        }
        setBoundedLru(this.staticCache, feedCfg.id, index, this.maxStaticFeeds);
        if (
          this.sqliteStore.enabled &&
          index.stops.size > 0 &&
          index.trips.size > 0 &&
          !this.sqliteStore.hasDatabase(feedCfg.id, feedCfg.staticGtfsUrl)
        ) {
          void this.sqliteStore
            .saveCompactIndex(feedCfg.id, feedCfg.staticGtfsUrl!, index)
            .then(() =>
              this.sqliteStore.ensureStopTimesIndexed(
                feedCfg.id,
                feedCfg.staticGtfsUrl!,
                feedCfg.headers ?? {},
              ),
            )
            .then(() => {
              void this.diskCache.enforceDiskBudget(storageKeyForGtfsUrl(feedCfg.staticGtfsUrl!));
            })
            .catch(() => undefined);
        } else {
          void this.ensureDiskStopTimes(feedCfg);
        }
        if (
          index.hasMetroRoutes &&
          !index.metroStopIds &&
          !feedCfg.staticGtfsUrl!.startsWith('http://localhost')
        ) {
          await Promise.race([
            this.populateMetroStopsFromGtfs(feedCfg, index),
            new Promise<void>((resolve) => setTimeout(resolve, 600)),
          ]);
        }
        return index;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[RouteService] Impossibile caricare GTFS statico (${feedCfg.id}): ${msg}`);
        return null;
      } finally {
        this.inFlightStatic.delete(feedCfg.id);
      }
    })();

    this.inFlightStatic.set(feedCfg.id, promise);
    return promise;
  }

  private async populateMetroStopsFromGtfs(
    feedCfg: TransitFeedConfig,
    index: CompactGtfsIndex,
  ): Promise<void> {
    if (!feedCfg.staticGtfsUrl || index.metroStopIds) return;
    const inflight = this.inFlightMetroStops.get(feedCfg.id);
    if (inflight) return inflight;

    const task = (async () => {
      try {
        const metroRouteIds = new Set<string>();
        for (const [routeId, meta] of index.routes) {
          if (meta.routeType === 1 || meta.routeType === 401 || meta.routeType === 402) {
            metroRouteIds.add(routeId);
          }
        }
        if (metroRouteIds.size === 0) return;

        const metroTripIds = new Set<string>();
        for (const [tripId, tMeta] of index.trips) {
          if (metroRouteIds.has(tMeta.routeId)) {
            metroTripIds.add(tripId);
          }
        }
        if (metroTripIds.size === 0) return;

        const metroStops = new Set<string>();
        if (this.sqliteStore.enabled && this.sqliteStore.hasDatabase(feedCfg.id, feedCfg.staticGtfsUrl)) {
          const sqlMap = this.sqliteStore.getBatchTripStopTimes(feedCfg.id, metroTripIds);
          if (sqlMap) {
            for (const rows of sqlMap.values()) {
              for (const row of rows) {
                metroStops.add(row.stopId);
                const parent = index.stops.get(row.stopId)?.parentStation;
                if (parent && index.stops.get(parent)?.locationType === 1) metroStops.add(parent);
              }
            }
            if (metroStops.size > 0) {
              index.metroStopIds = metroStops;
              this.sqliteStore.updateMetroStops(feedCfg.id, metroStops);
            }
            return;
          }
        }
        if (this.diskCache.enabled) {
          const diskMap = await this.diskCache.lookupBatchTripStops(feedCfg.id, metroTripIds);
          if (diskMap) {
            for (const rows of diskMap.values()) {
              for (const row of rows) {
                metroStops.add(row.stopId);
                const parent = index.stops.get(row.stopId)?.parentStation;
                if (parent && index.stops.get(parent)?.locationType === 1) metroStops.add(parent);
              }
            }
            if (metroStops.size > 0) {
              index.metroStopIds = metroStops;
              this.sqliteStore.updateMetroStops(feedCfg.id, metroStops);
            }
            return;
          }
        }

        let tripCol = -1;
        let stopCol = -1;
        await streamZipEntryLines(
          feedCfg.staticGtfsUrl!,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const headers = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = headers.indexOf('trip_id');
              stopCol = headers.indexOf('stop_id');
              return tripCol >= 0 && stopCol >= 0;
            }
            const cols = parseCsvLine(line);
            const tid = (cols[tripCol] || '').trim();
            if (!metroTripIds.has(tid)) return;
            const sid = (cols[stopCol] || '').trim();
            if (!sid) return;
            metroStops.add(sid);
            const parent = index.stops.get(sid)?.parentStation;
            if (parent && index.stops.get(parent)?.locationType === 1) metroStops.add(parent);
          },
          feedCfg.headers ?? {},
          18_000,
        );

        if (metroStops.size > 0) {
          index.metroStopIds = metroStops;
          this.sqliteStore.updateMetroStops(feedCfg.id, metroStops);
        }
      } catch {
        // Non-fatal: surface classification continues
      } finally {
        this.inFlightMetroStops.delete(feedCfg.id);
      }
    })();

    this.inFlightMetroStops.set(feedCfg.id, task);
    return task;
  }

  private async loadTripUpdates(feedCfg: TransitFeedConfig): Promise<CachedTripUpdatesFeed | null> {
    const existing = this.tripUpdatesCache.get(feedCfg.id);
    const now = Date.now();
    if (existing && now - existing.fetchedAt < TRIP_UPDATES_TTL_MS) {
      return existing;
    }
    if (!feedCfg.tripUpdatesUrl) return existing ?? null;

    let promise = this.inFlightTripUpdates.get(feedCfg.id);
    if (!promise) {
      promise = (async () => {
        try {
          const res = await fetch(feedCfg.tripUpdatesUrl!, {
            headers: {
              Accept: 'application/x-protobuf, application/octet-stream',
              'User-Agent': 'GlobalTransit3D/1.0',
              ...(feedCfg.headers ?? {}),
            },
            signal: AbortSignal.timeout(4_000),
          });
          if (!res.ok) return existing ?? null;

        const buf = new Uint8Array(await res.arrayBuffer());
        const decoded = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf);

        const byTripId = new Map<string, CachedTripUpdateEntry>();
        const byVehicleId = new Map<string, CachedTripUpdateEntry>();
        const byStopId = new Map<
          string,
          Array<{ entry: CachedTripUpdateEntry; stopIdx: number }>
        >();

        for (const entity of decoded.entity) {
          const tu = entity.tripUpdate;
          if (!tu) continue;

          const stopUpdates: CachedTripUpdateEntry['stopUpdates'] = [];
          let propagatedDelaySec: number | undefined =
            typeof tu.delay === 'number' && tu.delay !== 0 ? tu.delay : undefined;

          for (const stu of tu.stopTimeUpdate ?? []) {
            if (!stu.stopId && typeof stu.stopSequence !== 'number') continue;
            const timeSec = decodeLong(stu.arrival?.time) ?? decodeLong(stu.departure?.time);
            const explicitDelay =
              typeof stu.arrival?.delay === 'number'
                ? stu.arrival.delay
                : typeof stu.departure?.delay === 'number'
                  ? stu.departure.delay
                  : undefined;

            if (explicitDelay !== undefined) {
              propagatedDelaySec = explicitDelay;
            }
            const delaySec = explicitDelay ?? propagatedDelaySec;

            stopUpdates.push({
              stopId: stu.stopId || '',
              sequence: typeof stu.stopSequence === 'number' ? stu.stopSequence : undefined,
              arrivalTimeMs: timeSec ? timeSec * 1000 : undefined,
              delaySec,
              isSkipped: stu.scheduleRelationship === 1 ? true : undefined,
            });
          }

          const rawTuDelay = typeof tu.delay === 'number' ? tu.delay : undefined;
          const hasExplicitTripDelay =
            Object.prototype.hasOwnProperty.call(tu, 'delay') && rawTuDelay !== undefined;
          const entryDelaySec =
            hasExplicitTripDelay && rawTuDelay !== 0
              ? rawTuDelay
              : propagatedDelaySec ?? (hasExplicitTripDelay ? rawTuDelay : undefined);

          const entry: CachedTripUpdateEntry = {
            tripId: tu.trip?.tripId || undefined,
            routeId: tu.trip?.routeId || undefined,
            isCancelled: tu.trip?.scheduleRelationship === 3,
            stopUpdates,
            delaySec: entryDelaySec,
          };

          if (tu.trip?.tripId) {
            byTripId.set(tu.trip.tripId, entry);
          }
          if (tu.vehicle?.id) {
            byVehicleId.set(tu.vehicle.id, entry);
          }
          for (let i = 0; i < stopUpdates.length; i++) {
            const sid = stopUpdates[i].stopId;
            if (!sid) continue;
            let list = byStopId.get(sid);
            if (!list) {
              list = [];
              byStopId.set(sid, list);
            }
            list.push({ entry, stopIdx: i });
          }
        }

        const feedData: CachedTripUpdatesFeed = {
          byTripId,
          byVehicleId,
          byStopId,
          fetchedAt: Date.now(),
        };
        setBoundedLru(this.tripUpdatesCache, feedCfg.id, feedData, 10);
        return feedData;
        } catch {
          return existing ?? null;
        } finally {
          this.inFlightTripUpdates.delete(feedCfg.id);
        }
      })();
      this.inFlightTripUpdates.set(feedCfg.id, promise);
    }

    // Stale-while-revalidate: if we have a recent cached feed (< 2 min), return it immediately (0 ms)
    // while the refresh finishes in the background so vehicle/stop clicks feel instant.
    if (existing && now - existing.fetchedAt < 120_000) {
      return existing;
    }
    return promise;
  }

  /**
   * Fast non-blocking TripUpdates accessor for live routing queries:
   * - Serves stale cached feeds up to 5 min old immediately (0ms) while refreshing in background.
   * - On cold cache, waits at most `maxWaitMs` before falling back to null (fetch continues in background).
   */
  private async loadTripUpdatesFast(
    feedCfg: TransitFeedConfig,
    maxWaitMs = 300,
  ): Promise<CachedTripUpdatesFeed | null> {
    const existing = this.tripUpdatesCache.get(feedCfg.id);
    const now = Date.now();
    if (existing) {
      if (now - existing.fetchedAt >= TRIP_UPDATES_TTL_MS && feedCfg.tripUpdatesUrl) {
        void this.loadTripUpdates(feedCfg).catch(() => undefined);
      }
      if (now - existing.fetchedAt < 5 * 60_000) {
        return existing;
      }
    }
    if (!feedCfg.tripUpdatesUrl) return existing ?? null;
    return raceWithTimeout(this.loadTripUpdates(feedCfg), maxWaitMs, existing ?? null);
  }

  /**
   * Ensures surface transit shapes (especially FlixBus / intercity buses with 1-5 km coarse shapes
   * or live vehicles that exited a highway) follow the real road / railway network rather than cutting straight.
   */
  private async resolveDetailedNetworkShape(params: {
    baseShape: Array<[number, number]>;
    vehicleType: VehicleType;
    feedId: string;
    routeKey: string;
    allStops: RouteStopInfo[];
    nextIdx: number;
    livePos?: { lat: number; lon: number };
  }): Promise<Array<[number, number]>> {
    const { baseShape, vehicleType, feedId, routeKey, allStops, nextIdx, livePos } = params;
    const supported = vehicleType === 'bus' || vehicleType === 'tram' || vehicleType === 'train';
    if (!supported) return baseShape;

    const maxGapMeters = vehicleType === 'train' ? 950 : 450;
    const isCoarse = hasCoarseShapeSegments(baseShape, maxGapMeters);

    if (isCoarse) {
      const rawWaypoints: Array<{ lat: number; lon: number }> =
        allStops.length >= 2
          ? allStops.map((s) => ({ lat: s.lat, lon: s.lon }))
          : baseShape.map(([lat, lon]) => ({ lat, lon }));
      if (rawWaypoints.length < 2) return baseShape;

      // If the live vehicle already took an exit/variant (> 150m off the coarse path), splice its position before next stop
      let waypoints = rawWaypoints;
      let liveGridKey = '';
      if (
        livePos &&
        vehicleType === 'bus' &&
        allStops.length >= 2 &&
        nextIdx >= 0 &&
        nextIdx < rawWaypoints.length
      ) {
        const nearest = findClosestCoordIndex(
          livePos.lat,
          livePos.lon,
          rawWaypoints.map((w) => [w.lat, w.lon]),
        );
        if (nearest.distMeters > 150) {
          waypoints = [
            ...rawWaypoints.slice(0, nextIdx),
            { lat: livePos.lat, lon: livePos.lon },
            ...rawWaypoints.slice(nextIdx),
          ];
          liveGridKey = `:div:${livePos.lat.toFixed(2)},${livePos.lon.toFixed(2)}:${nextIdx}`;
        }
      }

      const firstId = allStops[0]?.id ?? `${rawWaypoints[0].lat.toFixed(3)},${rawWaypoints[0].lon.toFixed(3)}`;
      const lastId =
        allStops[allStops.length - 1]?.id ??
        `${rawWaypoints[rawWaypoints.length - 1].lat.toFixed(3)},${rawWaypoints[rawWaypoints.length - 1].lon.toFixed(3)}`;
      const geomKey = `${feedId}:${routeKey}:${firstId}:${lastId}${liveGridKey}`;
      const snapped = await this.routeGeometry.snapStopsToNetwork(geomKey, vehicleType, waypoints, {
        maxWaypoints: vehicleType === 'train' ? 10 : 25,
        timeoutMs: vehicleType === 'bus' ? 1_100 : 1_000,
      });
      if (
        snapped.length >= 2 &&
        (baseShape.length < 2 || !hasCoarseShapeSegments(snapped, maxGapMeters))
      ) {
        return snapped;
      }
      return baseShape.length >= 2 ? baseShape : snapped;
    }

    // Fine static shape exists, but if a live bus exited the highway / diverged > 220m,
    // snap a live bridge from its current road position to the upcoming stop and stitch onto the remaining shape.
    if (
      livePos &&
      vehicleType === 'bus' &&
      baseShape.length >= 2 &&
      nextIdx >= 0 &&
      nextIdx < allStops.length
    ) {
      const offDist = findClosestCoordIndex(livePos.lat, livePos.lon, baseShape).distMeters;
      if (offDist > 220 && offDist < 25_000) {
        const targetStop = allStops[nextIdx];
        const bridgeKey = `rejoin:${feedId}:${routeKey}:${livePos.lat.toFixed(3)},${livePos.lon.toFixed(3)}:${targetStop.id}`;
        const bridge = await this.routeGeometry.snapStopsToNetwork(
          bridgeKey,
          'bus',
          [
            { lat: livePos.lat, lon: livePos.lon },
            { lat: targetStop.lat, lon: targetStop.lon },
          ],
          { allowSegmentedFallback: false, maxWaypoints: 4, timeoutMs: 1100 },
        );
        if (bridge.length > 2) {
          const joinHit = findClosestCoordIndex(targetStop.lat, targetStop.lon, baseShape);
          if (joinHit.idx >= 0 && joinHit.idx < baseShape.length - 1) {
            return [...bridge, ...baseShape.slice(joinHit.idx + 1)];
          }
        }
      }
    }

    return baseShape;
  }
}
