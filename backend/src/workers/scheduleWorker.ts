import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import {
  SCHEDULE_TRANSIT_FEEDS,
  TFL_FEED_CONFIGS,
  type TransitFeedConfig,
} from '../config/transitFeeds.js';
import type { GtfsSqliteStore } from '../services/gtfsSqliteStore.js';
import type { RouteService } from '../services/routeService.js';
import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  RouteStopInfo,
  StopArrivalInfo,
  VehicleRecord,
  VehicleRouteDetails,
  VehicleType,
} from '../types.js';
import { computeBearingDegrees, haversineDistanceMeters } from '../utils/geo.js';
import {
  buildCompactGtfsIndex,
  forEachCsvRow,
  getZonedDayInfo,
  parseCsvLine,
  type CompactGtfsIndex,
} from '../utils/gtfsParser.js';
import {
  fetchSelectiveZipEntries,
  streamZipEntryLines,
} from '../utils/zipSelectiveExtractor.js';

interface CompactScheduledTrip {
  tripId: string;
  routeId: string;
  shortName: string;
  vehicleType: VehicleType;
  priorityRank: number;
  callsign: string;
  headsign: string;
  shapeId: string;
  startSec: number;
  endSec: number;
  stopIds: string[];
  stopSecs: Int32Array;
}

interface ScheduledRtUpdate {
  delaySec?: number;
  isCancelled?: boolean;
}

interface LoadedScheduleFeed {
  cfg: TransitFeedConfig;
  idx: CompactGtfsIndex;
  trips: CompactScheduledTrip[];
  tripsById: Map<string, CompactScheduledTrip>;
  stopArrivals: Map<string, Array<{ tripIdx: number; sec: number }>>;
  rtUpdates: Map<string, ScheduledRtUpdate>;
}

const WINDOW_HALF_SEC = 20 * 60; // ±20 min active window (B4)
const WINDOW_REFRESH_MS = 5 * 60_000;

interface WindowedScheduleFeed {
  cfg: TransitFeedConfig;
  sqliteFeedId: string;
  agencyTimezone: string;
  routes: Map<string, { shortName: string; longName: string; routeType?: number }>;
  allowedRouteIds?: Set<string>;
  activeDateKey: string;
  activeServices: Set<string>;
  activeServicesByDate?: Map<string, Set<string> | null>;
  windowTrips: CompactScheduledTrip[];
  windowTripsById: Map<string, CompactScheduledTrip>;
  windowStops: Map<string, { code?: string; name: string; lat: number; lon: number }>;
  lastWindowRefreshMs: number;
  rtUpdates: Map<string, ScheduledRtUpdate>;
}

interface TflStationMeta {
  id: string;
  name: string;
  lat: number;
  lon: number;
}

interface TflPrediction {
  vehicleId?: string;
  naptanId?: string;
  stationName?: string;
  lineId?: string;
  lineName?: string;
  towards?: string;
  destinationName?: string;
  timeToStation?: number;
}

interface TflTrackedRoute {
  stops: RouteStopInfo[];
  destination?: string;
  lineName: string;
}

function getZonedClock(
  timeZone: string | undefined,
  nowMs = Date.now(),
): {
  yyyymmdd: string;
  weekdayIdx: number;
  midnightEpochMs: number;
  yesterdayMidnightEpochMs: number;
  secOfDay: number;
} {
  const info = getZonedDayInfo(timeZone, nowMs);
  return {
    yyyymmdd: info.today,
    weekdayIdx: info.weekdayIdx,
    midnightEpochMs: info.midnightEpochMs,
    yesterdayMidnightEpochMs: info.yesterdayMidnightEpochMs,
    secOfDay: Math.max(0, Math.round((nowMs - info.midnightEpochMs) / 1000)),
  };
}

function parseClockToSec(raw: string): number {
  const parts = raw.trim().split(':');
  if (parts.length !== 3) return -1;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return -1;
  return h * 3600 + m * 60 + s;
}

function computeActiveServices(
  calendarTxt: string | undefined,
  calendarDatesTxt: string | undefined,
  yyyymmdd: string,
  weekdayIdx: number,
): Set<string> {
  const active = new Set<string>();
  const dayCols = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const dayCol = dayCols[weekdayIdx] || 'monday';

  forEachCsvRow(calendarTxt, (h, row) => {
    const sid = (row[h.get('service_id') ?? -1] || '').trim();
    const flag = (row[h.get(dayCol) ?? -1] || '').trim();
    const start = (row[h.get('start_date') ?? -1] || '').trim();
    const end = (row[h.get('end_date') ?? -1] || '').trim();
    if (sid && flag === '1' && start <= yyyymmdd && yyyymmdd <= end) {
      active.add(sid);
    }
  });

  forEachCsvRow(calendarDatesTxt, (h, row) => {
    const sid = (row[h.get('service_id') ?? -1] || '').trim();
    const date = (row[h.get('date') ?? -1] || '').trim();
    const exc = (row[h.get('exception_type') ?? -1] || '').trim();
    if (!sid || date !== yyyymmdd) return;
    if (exc === '1') active.add(sid);
    else if (exc === '2') active.delete(sid);
  });

  return active;
}

function resolveScheduledRouteType(
  cfg: TransitFeedConfig,
  routeId: string,
  shortName: string,
  routeTypeStr: string,
): { type: VehicleType; cleanRoute: string } | null {
  const rt = Number(routeTypeStr);
  const gtfsType = Number.isFinite(rt) ? rt : undefined;
  const mode = cfg.schedule?.mode ?? 'full';

  if (cfg.classify) {
    const res = cfg.classify(shortName || routeId, '', gtfsType);
    if (mode === 'metro-only') {
      return res.type === 'metro' ? { type: 'metro', cleanRoute: res.cleanRoute || shortName } : null;
    }
    return { type: res.type, cleanRoute: res.cleanRoute || shortName };
  }

  if (gtfsType === 1 || (gtfsType !== undefined && gtfsType >= 400 && gtfsType < 500)) {
    return { type: 'metro', cleanRoute: shortName };
  }
  if (mode === 'metro-only') return null;
  if (gtfsType === 0 || (gtfsType !== undefined && gtfsType >= 900 && gtfsType < 1000)) {
    return { type: 'tram', cleanRoute: shortName };
  }
  if (gtfsType === 2 || (gtfsType !== undefined && gtfsType >= 100 && gtfsType < 200)) {
    return { type: 'train', cleanRoute: shortName };
  }
  if (gtfsType === 4) {
    return { type: 'ship', cleanRoute: shortName };
  }
  return { type: 'bus', cleanRoute: shortName };
}

function enrichScheduledTripIdentity(params: {
  feedId: string;
  routeId: string;
  baseShortName: string;
  baseType: VehicleType;
  headsign: string;
  tripShortName: string;
  stopIds: string[];
  idx: CompactGtfsIndex;
}): {
  shortName: string;
  vehicleType: VehicleType;
  callsign: string;
  headsign: string;
  priorityRank: number;
} {
  const { feedId, routeId, baseShortName, baseType, tripShortName, stopIds, idx } = params;
  let vehicleType = baseType;
  let shortName = baseShortName;
  let headsign = params.headsign.trim();
  let priorityRank = vehicleType === 'train' ? 2 : vehicleType === 'metro' || vehicleType === 'tram' ? 1 : 3;

  const typeLabel =
    vehicleType === 'metro'
      ? 'Metro'
      : vehicleType === 'tram'
        ? 'Tram'
        : vehicleType === 'train'
          ? 'Treno'
          : 'Linea';
  let callsign = `${typeLabel} ${shortName}`.trim();

  if (feedId === 'fr-sncf') {
    const trainNum = /^\d{3,6}$/.test(headsign) ? headsign : tripShortName;
    const stopTag = stopIds.find((sid) => sid.startsWith('StopPoint:OCE')) || '';
    if (/OCEOUIGO/i.test(stopTag)) {
      vehicleType = 'train';
      shortName = 'OUIGO';
      callsign = trainNum ? `OUIGO ${trainNum}` : 'OUIGO';
      priorityRank = 0;
    } else if (/OCETGV\s*INOUI/i.test(stopTag)) {
      vehicleType = 'train';
      shortName = 'TGV';
      callsign = trainNum ? `TGV INOUI ${trainNum}` : 'TGV INOUI';
      priorityRank = 0;
    } else if (/OCELyria/i.test(stopTag)) {
      vehicleType = 'train';
      shortName = 'Lyria';
      callsign = trainNum ? `TGV Lyria ${trainNum}` : 'TGV Lyria';
      priorityRank = 0;
    } else if (/OCEICE/i.test(stopTag)) {
      vehicleType = 'train';
      shortName = 'ICE';
      callsign = trainNum ? `ICE ${trainNum}` : 'ICE';
      priorityRank = 0;
    } else if (/OCEINTERCITES\s+de\s+nuit/i.test(stopTag)) {
      vehicleType = 'train';
      shortName = 'ICN';
      callsign = trainNum ? `Intercités Nuit ${trainNum}` : 'Intercités Nuit';
      priorityRank = 1;
    } else if (/OCEINTERCITES/i.test(stopTag)) {
      vehicleType = 'train';
      shortName = 'IC';
      callsign = trainNum ? `Intercités ${trainNum}` : 'Intercités';
      priorityRank = 1;
    } else if (/OCETramTrain/i.test(stopTag)) {
      vehicleType = 'tram';
      callsign = `TramTrain ${shortName}`;
      priorityRank = 2;
    } else if (/OCECar\b/i.test(stopTag)) {
      vehicleType = 'bus';
      callsign = `Car TER ${shortName}`;
      priorityRank = 4;
    } else {
      shortName = shortName && shortName.length <= 5 ? `TER ${shortName}` : 'TER';
      callsign = trainNum ? `TER ${trainNum}` : shortName;
      priorityRank = 2;
    }
    if (!headsign || /^\d{3,6}$/.test(headsign)) {
      headsign = idx.stops.get(stopIds[stopIds.length - 1])?.name || headsign;
    }
  } else if (feedId === 'eu-eurostar') {
    const num = tripShortName || (/^\d{3,5}/.exec(routeId)?.[0] ?? '');
    shortName = num ? `ES ${num}` : 'ES';
    callsign = num ? `Eurostar ${num}` : 'Eurostar';
    priorityRank = 0;
  } else if (feedId === 'fr-trenitalia') {
    const num = /^\d{3,5}$/.test(routeId) ? routeId : tripShortName;
    shortName = num ? `FR ${num}` : 'FR';
    callsign = num ? `Frecciarossa ${num}` : 'Frecciarossa';
    priorityRank = 0;
  } else if (feedId === 'de-db-fv') {
    callsign = shortName || 'DB';
    priorityRank = /^(ICE|ECE)\b/i.test(shortName) ? 0 : 1;
  } else if (feedId === 'be-sncb') {
    callsign = tripShortName ? `${shortName} ${tripShortName}` : `SNCB ${shortName}`;
    priorityRank = /^IC\b/i.test(shortName) ? 1 : 2;
  } else if (feedId === 'fr-transilien') {
    const upper = shortName.toUpperCase();
    const isRer = ['A', 'B', 'C', 'D', 'E'].includes(upper);
    shortName = isRer ? `RER ${upper}` : upper;
    const suffix = tripShortName ? ` · ${tripShortName}` : '';
    callsign = `${isRer ? shortName : upper === 'TER' ? 'TER' : `Transilien ${upper}`}${suffix}`;
    priorityRank = isRer ? 1 : 2;
  }

  if (!headsign) {
    headsign = idx.stops.get(stopIds[stopIds.length - 1])?.name || '';
  }

  return { shortName, vehicleType, callsign, headsign, priorityRank };
}

/**
 * Normalized worker handling all JSON-configured GTFS schedule-synthesized transit feeds
 * (Milano ATM, Genova AMT, Torino/Roma Metro overlays) plus TfL London Underground.
 */
export class ScheduleWorker {
  private readonly store: InMemorySpatialStore;
  private readonly routeService: RouteService;
  private readonly scheduleConfigs: TransitFeedConfig[];
  private readonly tflConfigs: TransitFeedConfig[];

  private readonly scheduleFeeds: LoadedScheduleFeed[] = [];
  private readonly windowedFeeds: WindowedScheduleFeed[] = [];
  private readonly scheduledTripsByVehicleId = new Map<
    string,
    { feed?: LoadedScheduleFeed; wFeed?: WindowedScheduleFeed; trip: CompactScheduledTrip }
  >();

  private readonly tflStations = new Map<string, TflStationMeta>();
  private readonly tflRoutesByVehicleId = new Map<string, TflTrackedRoute>();
  private tflStationsLoaded = false;

  private schedTimer?: NodeJS.Timeout;
  private rtTimer?: NodeJS.Timeout;
  private tflTimer?: NodeJS.Timeout;
  private initDelayTimer?: NodeJS.Timeout;
  private isPollingTfl = false;
  private isPollingRt = false;
  private stopped = false;
  private readonly shouldEmit?: () => boolean;

  constructor(
    store: InMemorySpatialStore,
    routeService: RouteService,
    options?: {
      scheduleFeeds?: TransitFeedConfig[];
      tflFeeds?: TransitFeedConfig[];
      shouldEmit?: () => boolean;
    },
  ) {
    this.store = store;
    this.routeService = routeService;
    this.shouldEmit = options?.shouldEmit;
    const allowlist = process.env.SCHEDULE_FEEDS_ALLOWLIST?.split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const baseSchedule = options?.scheduleFeeds ?? SCHEDULE_TRANSIT_FEEDS;
    this.scheduleConfigs =
      allowlist && allowlist.length > 0
        ? baseSchedule.filter((f) => allowlist.includes(f.id))
        : baseSchedule;
    this.tflConfigs =
      options?.tflFeeds ??
      (process.env.ENABLE_TFL_WORKER === 'false' ? [] : TFL_FEED_CONFIGS);

    for (const tfl of this.tflConfigs) {
      this.routeService.registerLiveRouteProvider(tfl.id, (vehicle, trail) =>
        this.getTflVehicleRoute(vehicle, trail),
      );
    }

    for (const src of this.scheduleConfigs) {
      this.routeService.registerLiveRouteProvider(src.id, (vehicle, trail) =>
        this.getScheduledVehicleRoute(vehicle, trail),
      );
      this.routeService.registerScheduledStopProvider(src.id, (stopId, _feedId, nowMs) =>
        this.getScheduledStopArrivals(src.id, stopId, nowMs),
      );
      this.routeService.registerScheduledTripProvider(src.id, (tripId) =>
        this.getScheduledTripStopTimes(src.id, tripId),
      );
      if (src.schedule?.overlayFeedId) {
        const targetId = src.schedule.overlayFeedId;
        this.routeService.registerScheduledStopProvider(targetId, (stopId, _feedId, nowMs) =>
          this.getScheduledStopArrivals(src.id, stopId, nowMs),
        );
        this.routeService.registerScheduledTripProvider(targetId, (tripId) =>
          this.getScheduledTripStopTimes(src.id, tripId),
        );
      }
    }
  }

  start(): void {
    this.stopped = false;
    const names = [
      ...this.scheduleConfigs.map((s) => s.id),
      ...this.tflConfigs.map((t) => t.id),
    ].join(', ');
    console.log(`[ScheduleWorker] Avvio feed programmati & metro da JSON (${names})`);

    if (this.tflConfigs.length > 0) {
      this.initDelayTimer = setTimeout(() => {
        if (!this.stopped) void this.initTfl();
      }, 1_200);
      this.initDelayTimer.unref();

      this.tflTimer = setInterval(() => {
        void this.pollTflArrivals();
      }, 20_000);
      this.tflTimer.unref();
    }

    // Stagger heavy GTFS schedule downloads so startup HTTP/WebSocket & RT stay instantaneous
    setTimeout(() => {
      if (!this.stopped) void this.initScheduleFeeds();
    }, 600).unref();

    this.schedTimer = setInterval(() => {
      if (this.shouldEmit && !this.shouldEmit()) return;
      this.emitActiveScheduledVehicles();
    }, 10_000);
    this.schedTimer.unref();

    this.rtTimer = setInterval(() => {
      void this.pollScheduledRtUpdates();
    }, 35_000);
    this.rtTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.initDelayTimer) {
      clearTimeout(this.initDelayTimer);
      this.initDelayTimer = undefined;
    }
    if (this.tflTimer) {
      clearInterval(this.tflTimer);
      this.tflTimer = undefined;
    }
    if (this.schedTimer) {
      clearInterval(this.schedTimer);
      this.schedTimer = undefined;
    }
    if (this.rtTimer) {
      clearInterval(this.rtTimer);
      this.rtTimer = undefined;
    }
    this.scheduledTripsByVehicleId.clear();
    this.tflRoutesByVehicleId.clear();
  }

  private async initTfl(): Promise<void> {
    const lines = this.tflConfigs.flatMap((c) => c.tflLines ?? []);
    if (lines.length === 0) return;
    try {
      for (let i = 0; i < lines.length; i += 4) {
        if (this.stopped) return;
        const batch = lines.slice(i, i + 4);
        await Promise.allSettled(
          batch.map(async (line) => {
            const res = await fetch(`https://api.tfl.gov.uk/Line/${line}/StopPoints`, {
              headers: { Accept: 'application/json', 'User-Agent': 'GlobalTransit3D/1.0' },
              signal: AbortSignal.timeout(8_000),
            });
            if (!res.ok) return;
            const list = (await res.json()) as Array<{
              id?: string;
              naptanId?: string;
              commonName?: string;
              lat?: number;
              lon?: number;
            }>;
            for (const sp of list) {
              const id = sp.naptanId || sp.id;
              if (!id || typeof sp.lat !== 'number' || typeof sp.lon !== 'number') continue;
              this.tflStations.set(id, {
                id,
                name: (sp.commonName || id).replace(/\s+Underground Station$/i, ''),
                lat: sp.lat,
                lon: sp.lon,
              });
            }
          }),
        );
      }
      this.tflStationsLoaded = this.tflStations.size > 0;
      if (this.tflStationsLoaded) {
        await this.pollTflArrivals();
      }
    } catch {
      // Graceful fallback
    }
  }

  private async pollTflArrivals(): Promise<void> {
    if (this.stopped || !this.tflStationsLoaded || this.isPollingTfl) return;
    const lines = this.tflConfigs.flatMap((c) => c.tflLines ?? []);
    if (lines.length === 0) return;

    this.isPollingTfl = true;
    try {
      const url = `https://api.tfl.gov.uk/Line/${lines.join(',')}/Arrivals`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': 'GlobalTransit3D/1.0' },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return;

      const preds = (await res.json()) as TflPrediction[];
      const byTrain = new Map<string, TflPrediction[]>();

      for (const p of preds) {
        if (!p.vehicleId || !p.lineId || !p.naptanId || typeof p.timeToStation !== 'number') continue;
        if (!this.tflStations.has(p.naptanId)) continue;
        const key = `${p.lineId}:${p.vehicleId}`;
        let arr = byTrain.get(key);
        if (!arr) {
          arr = [];
          byTrain.set(key, arr);
        }
        arr.push(p);
      }

      const now = Date.now();
      const batch: VehicleRecord[] = [];
      const activeIds = new Set<string>();

      for (const [key, list] of byTrain) {
        list.sort((a, b) => (a.timeToStation ?? 9999) - (b.timeToStation ?? 9999));
        const next = list[0];
        const stNext = next.naptanId ? this.tflStations.get(next.naptanId) : undefined;
        if (!stNext) continue;

        let lat = stNext.lat;
        let lon = stNext.lon;
        let heading = 0;

        const second = list[1]?.naptanId ? this.tflStations.get(list[1].naptanId) : undefined;
        if (second) {
          heading = computeBearingDegrees(stNext.lat, stNext.lon, second.lat, second.lon);
          const fracBack = Math.min(0.45, Math.max(0.02, (next.timeToStation ?? 0) / 180));
          lat = stNext.lat - (second.lat - stNext.lat) * fracBack;
          lon = stNext.lon - (second.lon - stNext.lon) * fracBack;
        }

        const vid = `london-tfl:${key}`;
        activeIds.add(vid);
        const lineName = next.lineName || next.lineId || 'Tube';
        const shortRoute = lineName.slice(0, 5).toUpperCase();

        const stops: RouteStopInfo[] = list.map((p, idx) => {
          const st = p.naptanId ? this.tflStations.get(p.naptanId) : undefined;
          const etaMs = now + (p.timeToStation ?? 0) * 1000;
          return {
            id: p.naptanId || `tfl-${idx}`,
            name: st?.name || p.stationName || p.naptanId || 'Station',
            lat: st?.lat ?? stNext.lat,
            lon: st?.lon ?? stNext.lon,
            sequence: idx + 1,
            arrivalTimeMs: etaMs,
            scheduledTimeMs: etaMs,
            realTimeMs: etaMs,
            isNext: idx === 0,
            isPassed: false,
          };
        });

        this.tflRoutesByVehicleId.set(vid, {
          stops,
          destination: (next.destinationName || next.towards || '').replace(
            /\s+Underground Station$/i,
            '',
          ),
          lineName,
        });

        batch.push({
          id: vid,
          type: 'metro',
          callsign: `Tube ${lineName} · ${next.vehicleId}`,
          lat,
          lon,
          altitude: 0,
          speed: (next.timeToStation ?? 0) <= 15 ? 0 : 12,
          heading,
          updatedAt: now,
          meta: {
            operator: 'TfL London Underground',
            city: 'London',
            routeId: shortRoute,
            rawRouteId: next.lineId,
            vehicleRawId: next.vehicleId,
            stopId: next.naptanId,
            source: 'london-tfl',
          },
        });
      }

      for (const existingId of this.tflRoutesByVehicleId.keys()) {
        if (!activeIds.has(existingId)) {
          this.tflRoutesByVehicleId.delete(existingId);
        }
      }

      if (batch.length > 0) {
        this.store.upsertBatch(batch);
      }
    } catch {
      // Transient TfL timeout
    } finally {
      this.isPollingTfl = false;
    }
  }

  private getTflVehicleRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
  ): VehicleRouteDetails | null {
    const info = this.tflRoutesByVehicleId.get(vehicle.id);
    if (!info) return null;
    const shape: Array<[number, number]> = info.stops.map((s) => [s.lat, s.lon]);
    return {
      vehicleId: vehicle.id,
      routeShortName: vehicle.meta?.routeId,
      routeLongName: `${info.lineName} Line`,
      destination: info.destination,
      nextStop: info.stops[0],
      previousStops: [],
      upcomingStops: info.stops,
      allStops: info.stops,
      shape,
      trail,
      source: 'gtfs',
    };
  }

  private async initScheduleFeeds(): Promise<void> {
    // Load lighter/metro/rail schedule ZIPs first so fast feeds appear immediately without queuing
    const ordered = [...this.scheduleConfigs].sort(
      (a, b) => (a.schedule?.loadPriority ?? 50) - (b.schedule?.loadPriority ?? 50),
    );
    for (const src of ordered) {
      if (this.stopped || !src.staticGtfsUrl) continue;
      await this.loadSingleScheduleFeed(src);
    }

    // Retry once after brief cooldown if any feed failed transiently (e.g. CDN/Range rate limit)
    const missing = ordered.filter(
      (src) =>
        src.staticGtfsUrl &&
        !this.scheduleFeeds.some((f) => f.cfg.id === src.id) &&
        !this.windowedFeeds.some((f) => f.cfg.id === src.id),
    );
    if (missing.length > 0 && !this.stopped) {
      await new Promise((r) => setTimeout(r, 4_000));
      for (const src of missing) {
        if (this.stopped) break;
        await this.loadSingleScheduleFeed(src);
      }
    }

    void this.pollScheduledRtUpdates();
  }

  private async pollScheduledRtUpdates(): Promise<void> {
    if (this.stopped || this.isPollingRt) return;
    const rtFeeds = this.scheduleFeeds.filter((f) => Boolean(f.cfg.tripUpdatesUrl));
    const rtWindowed = this.windowedFeeds.filter((f) => Boolean(f.cfg.tripUpdatesUrl));
    if (rtFeeds.length === 0 && rtWindowed.length === 0) return;

    this.isPollingRt = true;
    try {
      await Promise.allSettled([
        ...rtFeeds.map((feed) => this.refreshScheduleFeedRt(feed)),
        ...rtWindowed.map((feed) => this.refreshScheduleFeedRt(feed)),
      ]);
    } finally {
      this.isPollingRt = false;
    }
  }

  private async refreshScheduleFeedRt(feed: {
    cfg: TransitFeedConfig;
    rtUpdates: Map<string, ScheduledRtUpdate>;
  }): Promise<void> {
    if (!feed.cfg.tripUpdatesUrl || this.stopped) return;
    try {
      const res = await fetch(feed.cfg.tripUpdatesUrl, {
        headers: {
          Accept: 'application/x-protobuf, application/octet-stream, */*',
          'User-Agent': 'GlobalTransit3D/1.0',
          ...(feed.cfg.headers ?? {}),
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) return;
      const buf = new Uint8Array(await res.arrayBuffer());
      const msg = GtfsRealtimeBindings.transit_realtime.FeedMessage.decode(buf);
      const next = new Map<string, ScheduledRtUpdate>();
      for (const entity of msg.entity) {
        const tu = entity.tripUpdate;
        const tid = tu?.trip?.tripId?.trim();
        if (!tu || !tid) continue;
        const isCancelled = tu.trip?.scheduleRelationship === 3;
        let delaySec = typeof tu.delay === 'number' ? tu.delay : undefined;
        if (delaySec === undefined && tu.stopTimeUpdate?.length) {
          for (const stu of tu.stopTimeUpdate) {
            const d = stu.arrival?.delay ?? stu.departure?.delay;
            if (typeof d === 'number') {
              delaySec = d;
              break;
            }
          }
        }
        next.set(tid, { delaySec, isCancelled: isCancelled || undefined });
      }
      if (next.size > 0) {
        feed.rtUpdates = next;
      }
    } catch {
      // Transient RT feed timeout is non-fatal
    }
  }

  private async tryLoadWindowedScheduleFeed(
    src: TransitFeedConfig,
    sqliteStore: GtfsSqliteStore,
  ): Promise<boolean> {
    if (!sqliteStore.enabled || !src.staticGtfsUrl) return false;
    if (this.windowedFeeds.some((f) => f.cfg.id === src.id)) return true;
    const targetSeedFeedId = src.schedule?.overlayFeedId || src.id;
    const sqliteFeedId = src.id;
    if (src.schedule?.mode !== 'metro-only') {
      this.routeService.registerFeeds([src]);
    }

    if (!sqliteStore.hasDatabase(sqliteFeedId, src.staticGtfsUrl)) {
      const files = await fetchSelectiveZipEntries(
        src.staticGtfsUrl,
        [
          'agency.txt',
          'routes.txt',
          'stops.txt',
          'trips.txt',
          'calendar.txt',
          'calendar_dates.txt',
          'shapes.txt',
        ],
        src.headers ?? {},
        28_000,
      );
      if (this.stopped || files.size === 0) return false;
      const idx = buildCompactGtfsIndex(files);
      files.clear();
      if (idx.stops.size === 0 || idx.trips.size === 0) return false;
      await sqliteStore.saveCompactIndex(sqliteFeedId, src.staticGtfsUrl, idx);
    }

    const meta = sqliteStore.getMeta(sqliteFeedId);
    if (!meta?.stopTimesReady) {
      const ok = await sqliteStore.ensureStopTimesIndexed(
        sqliteFeedId,
        src.staticGtfsUrl,
        src.headers ?? {},
      );
      if (!ok) return false;
    }

    const routes = sqliteStore.getFeedRoutes(sqliteFeedId);
    if (!routes || routes.size === 0) return false;

    const allowedRouteIds = new Set<string>();
    for (const [rid, rMeta] of routes) {
      const classified = resolveScheduledRouteType(
        src,
        rid,
        (rMeta.shortName || rid).trim(),
        rMeta.routeType !== undefined ? String(rMeta.routeType) : '',
      );
      if (classified) allowedRouteIds.add(rid);
    }
    if (allowedRouteIds.size === 0) return false;

    const isMetroOnlyFeed = src.schedule?.mode === 'metro-only';
    const overrides = sqliteStore.getStopTypeOverridesFromModes(
      sqliteFeedId,
      (rt) => resolveScheduledRouteType(src, '', '', String(rt))?.type,
      isMetroOnlyFeed,
    );
    if (overrides && overrides.size > 0) {
      this.routeService.registerStopTypeOverrides(targetSeedFeedId, overrides);
    }

    const wFeed: WindowedScheduleFeed = {
      cfg: src,
      sqliteFeedId,
      agencyTimezone: meta?.agencyTimezone || 'Europe/Rome',
      routes,
      allowedRouteIds,
      activeDateKey: '',
      activeServices: new Set(),
      windowTrips: [],
      windowTripsById: new Map(),
      windowStops: new Map(),
      lastWindowRefreshMs: 0,
      rtUpdates: new Map(),
    };

    const refreshed = this.refreshWindowedFeed(wFeed, sqliteStore, Date.now());
    if (!refreshed) return false;

    this.windowedFeeds.push(wFeed);
    console.log(
      `[ScheduleWorker] Caricato ${src.id} (SQLite windowed B4): ${wFeed.windowTrips.length} corse nella finestra ±20m`,
    );
    if (src.tripUpdatesUrl) {
      void this.refreshScheduleFeedRt(wFeed);
    }
    this.emitActiveScheduledVehicles();
    return true;
  }

  private refreshWindowedFeed(
    wFeed: WindowedScheduleFeed,
    sqliteStore: GtfsSqliteStore,
    nowMs: number,
  ): boolean {
    const { yyyymmdd, weekdayIdx, secOfDay } = getZonedClock(wFeed.agencyTimezone, nowMs);
    if (wFeed.activeDateKey !== yyyymmdd) {
      const svcs = sqliteStore.getActiveServiceIdsWithWeekdayFallback(
        wFeed.sqliteFeedId,
        yyyymmdd,
        weekdayIdx,
      );
      if (!svcs) return false;
      wFeed.activeServices = svcs;
      wFeed.activeDateKey = yyyymmdd;
    }

    const windows: Array<[number, number]> = [
      [Math.max(0, secOfDay - WINDOW_HALF_SEC), secOfDay + WINDOW_HALF_SEC],
    ];
    if (secOfDay < 12_600) {
      windows.push([secOfDay + 86_400 - WINDOW_HALF_SEC, secOfDay + 86_400 + WINDOW_HALF_SEC]);
    }

    const rawTrips = sqliteStore.getScheduledTripsInWindow(
      wFeed.sqliteFeedId,
      wFeed.activeServices,
      windows,
      wFeed.allowedRouteIds,
      1_600,
    );
    if (!rawTrips) return false;

    const modePriority: Record<VehicleType, number> = {
      metro: 0,
      tram: 1,
      train: 2,
      bus: 3,
      ship: 4,
      aircraft: 5,
    };

    const nextTrips: CompactScheduledTrip[] = [];
    const nextById = new Map<string, CompactScheduledTrip>();
    const nextStops = new Map<string, { code?: string; name: string; lat: number; lon: number }>();

    const dummyStops = {
      get: (sid: string) => nextStops.get(sid),
    } as unknown as CompactGtfsIndex['stops'];
    const dummyIdx = {
      stops: dummyStops,
      routes: wFeed.routes,
    } as unknown as CompactGtfsIndex;

    for (let i = 0; i < rawTrips.length; i++) {
      const t = rawTrips[i];
      for (let j = 0; j < t.stopIds.length; j++) {
        const sm = t.stopsMeta[j];
        if (sm && !nextStops.has(t.stopIds[j])) nextStops.set(t.stopIds[j], sm);
      }
      const rMeta = wFeed.routes.get(t.routeId);
      const shortName = (rMeta?.shortName || t.routeId).trim();
      const classified = resolveScheduledRouteType(
        wFeed.cfg,
        t.routeId,
        shortName,
        rMeta?.routeType !== undefined ? String(rMeta.routeType) : '',
      );
      if (!classified) continue;
      const enriched = enrichScheduledTripIdentity({
        feedId: wFeed.cfg.id,
        routeId: t.routeId,
        baseShortName: classified.cleanRoute.replace(/U$/i, ''),
        baseType: classified.type,
        headsign: t.headsign,
        tripShortName: '',
        stopIds: t.stopIds,
        idx: dummyIdx,
      });
      const ct: CompactScheduledTrip = {
        tripId: t.tripId,
        routeId: t.routeId,
        shortName: enriched.shortName,
        vehicleType: enriched.vehicleType,
        priorityRank: enriched.priorityRank,
        callsign: enriched.callsign,
        headsign: enriched.headsign,
        shapeId: t.shapeId,
        startSec: t.startSec,
        endSec: t.endSec,
        stopIds: t.stopIds,
        stopSecs: t.stopSecs,
      };
      nextTrips.push(ct);
      nextById.set(ct.tripId, ct);
    }

    nextTrips.sort(
      (a, b) =>
        modePriority[a.vehicleType] - modePriority[b.vehicleType] ||
        a.priorityRank - b.priorityRank,
    );

    wFeed.windowTrips = nextTrips;
    wFeed.windowTripsById = nextById;
    wFeed.windowStops = nextStops;
    wFeed.lastWindowRefreshMs = nowMs;
    return true;
  }

  private async loadSingleScheduleFeed(src: TransitFeedConfig): Promise<void> {
    try {
      const sqliteStore = this.routeService.getSqliteStore();
      if (sqliteStore.enabled && src.staticGtfsUrl) {
        const loadedWindowed = await this.tryLoadWindowedScheduleFeed(src, sqliteStore);
        if (loadedWindowed) return;
      }
      const files = await fetchSelectiveZipEntries(
        src.staticGtfsUrl!,
        [
          'agency.txt',
          'routes.txt',
          'stops.txt',
          'trips.txt',
          'calendar.txt',
          'calendar_dates.txt',
          'shapes.txt',
        ],
        src.headers ?? {},
        28_000,
      );
      if (this.stopped) return;
      if (files.size === 0) {
        console.warn(`[ScheduleWorker] ${src.id}: archivio ZIP vuoto o non raggiungibile`);
        return;
      }

      const idx = buildCompactGtfsIndex(files);
      const { yyyymmdd, weekdayIdx } = getZonedClock(idx.agencyTimezone);
      let activeServices = computeActiveServices(
        files.get('calendar.txt'),
        files.get('calendar_dates.txt'),
        yyyymmdd,
        weekdayIdx,
      );

      // Fallback for static GTFS feeds whose calendar.txt end_date expired (e.g. milano-atm):
      // pick services matching today's weekday regardless of end_date so scheduled vehicles still appear.
      if (activeServices.size === 0) {
        const dayCols = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
        const dayCol = dayCols[weekdayIdx] || 'monday';
        forEachCsvRow(files.get('calendar.txt'), (h, row) => {
          const sid = (row[h.get('service_id') ?? -1] || '').trim();
          const flag = (row[h.get(dayCol) ?? -1] || '').trim();
          if (sid && flag === '1') activeServices.add(sid);
        });
      }

      const routeTypes = new Map<string, string>();
      forEachCsvRow(files.get('routes.txt'), (h, row) => {
        const rid = (row[h.get('route_id') ?? -1] || '').trim();
        const rtype = (row[h.get('route_type') ?? -1] || '').trim();
        if (rid) routeTypes.set(rid, rtype);
      });

      const targetSeedFeedId = src.schedule?.overlayFeedId || src.id;
      if (src.schedule?.mode !== 'metro-only') {
        this.routeService.registerFeeds([src]);
      }
      this.routeService.seedStaticIndex(targetSeedFeedId, idx);

      const targetTrips = new Map<
        string,
        {
          routeId: string;
          shortName: string;
          vehicleType: VehicleType;
          headsign: string;
          tripShortName: string;
          shapeId: string;
          stops: Array<{ stopId: string; seq: number; sec: number }>;
        }
      >();

      const parseTargetTrips = (filterServices: Set<string>) => {
        targetTrips.clear();
        forEachCsvRow(files.get('trips.txt'), (h, row) => {
          const tid = (row[h.get('trip_id') ?? -1] || '').trim();
          const rid = (row[h.get('route_id') ?? -1] || '').trim();
          const sid = (row[h.get('service_id') ?? -1] || '').trim();
          if (!tid || !rid) return;
          if (filterServices.size > 0 && sid && !filterServices.has(sid)) return;

          const rMeta = idx.routes.get(rid);
          const shortName = (rMeta?.shortName || rid).trim();
          const classified = resolveScheduledRouteType(src, rid, shortName, routeTypes.get(rid) || '');
          if (!classified) return;

          targetTrips.set(tid, {
            routeId: rid,
            shortName: classified.cleanRoute.replace(/U$/i, ''),
            vehicleType: classified.type,
            headsign: (row[h.get('trip_headsign') ?? -1] || '').trim(),
            tripShortName: (row[h.get('trip_short_name') ?? -1] || '').trim(),
            shapeId: (row[h.get('shape_id') ?? -1] || '').trim(),
            stops: [],
          });
        });
      };

      parseTargetTrips(activeServices);
      // If a partial calendar_dates.txt exception matched 0 trips, retry with all weekday services
      if (targetTrips.size === 0 && activeServices.size > 0) {
        parseTargetTrips(new Set());
      }

      files.clear();
      if (this.stopped) return;
      if (targetTrips.size === 0) {
        console.warn(`[ScheduleWorker] ${src.id}: 0 corse attive nel calendario odierno`);
        return;
      }

      let tripCol = -1;
      let stopCol = -1;
      let seqCol = -1;
      let arrCol = -1;
      let depCol = -1;

      await streamZipEntryLines(
        src.staticGtfsUrl!,
        'stop_times.txt',
        (line, lineIdx) => {
          if (this.stopped) return false;
          if (lineIdx === 0) {
            const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
            const headers = parseCsvLine(cleaned).map((c) => c.trim());
            tripCol = headers.indexOf('trip_id');
            stopCol = headers.indexOf('stop_id');
            seqCol = headers.indexOf('stop_sequence');
            arrCol = headers.indexOf('arrival_time');
            depCol = headers.indexOf('departure_time');
            return tripCol >= 0 && stopCol >= 0;
          }

          // Zero-alloc fast check for standard unquoted trip_id at col 0
          if (tripCol === 0 && line.length > 0 && line.charCodeAt(0) !== 34) {
            const comma = line.indexOf(',');
            if (comma <= 0) return;
            const fastTid = line.slice(0, comma).trim();
            if (!targetTrips.has(fastTid)) return;
          }

          const cols = parseCsvLine(line);
          const tid = (cols[tripCol] || '').trim();
          const entry = targetTrips.get(tid);
          if (!entry) return;

          const stopId = (cols[stopCol] || '').trim();
          const sec = parseClockToSec(cols[depCol] || cols[arrCol] || '');
          const seq = Number(cols[seqCol] || entry.stops.length + 1);
          if (stopId && sec >= 0 && idx.stops.has(stopId)) {
            entry.stops.push({ stopId, seq, sec });
          }
        },
        src.headers ?? {},
        65_000,
      );

      const modePriority: Record<VehicleType, number> = {
        metro: 0,
        tram: 1,
        train: 2,
        bus: 3,
        ship: 4,
        aircraft: 5,
      };

      const compactTrips: CompactScheduledTrip[] = [];
      for (const [tripId, t] of targetTrips) {
        if (t.stops.length < 2) continue;
        t.stops.sort((a, b) => a.seq - b.seq);
        const stopIds = t.stops.map((s) => s.stopId);
        const stopSecs = new Int32Array(t.stops.map((s) => s.sec));
        const enriched = enrichScheduledTripIdentity({
          feedId: src.id,
          routeId: t.routeId,
          baseShortName: t.shortName,
          baseType: t.vehicleType,
          headsign: t.headsign,
          tripShortName: t.tripShortName,
          stopIds,
          idx,
        });
        compactTrips.push({
          tripId,
          routeId: t.routeId,
          shortName: enriched.shortName,
          vehicleType: enriched.vehicleType,
          priorityRank: enriched.priorityRank,
          callsign: enriched.callsign,
          headsign: enriched.headsign,
          shapeId: t.shapeId,
          startSec: stopSecs[0],
          endSec: stopSecs[stopSecs.length - 1],
          stopIds,
          stopSecs,
        });
      }

      compactTrips.sort(
        (a, b) =>
          modePriority[a.vehicleType] - modePriority[b.vehicleType] ||
          a.priorityRank - b.priorityRank,
      );

      const isMetroOnlyFeed = src.schedule?.mode === 'metro-only';
      const stopArrivals = new Map<string, Array<{ tripIdx: number; sec: number }>>();
      const stopTypeOverrides = new Map<string, VehicleType>();
      for (let ti = 0; ti < compactTrips.length; ti++) {
        const trip = compactTrips[ti];
        for (let si = 0; si < trip.stopIds.length; si++) {
          const sId = trip.stopIds[si];
          const existingType = stopTypeOverrides.get(sId);
          if (!existingType || modePriority[trip.vehicleType] < modePriority[existingType]) {
            stopTypeOverrides.set(sId, trip.vehicleType);
            const parent = idx.stops.get(sId)?.parentStation;
            if (
              parent &&
              parent !== sId &&
              !isMetroOnlyFeed &&
              idx.stops.get(parent)?.locationType === 1
            ) {
              const existingParentType = stopTypeOverrides.get(parent);
              if (
                !existingParentType ||
                modePriority[trip.vehicleType] < modePriority[existingParentType]
              ) {
                stopTypeOverrides.set(parent, trip.vehicleType);
              }
            }
          }
          let list = stopArrivals.get(sId);
          if (!list) {
            list = [];
            stopArrivals.set(sId, list);
          }
          list.push({ tripIdx: ti, sec: trip.stopSecs[si] });
        }
      }

      if (stopTypeOverrides.size > 0) {
        this.routeService.registerStopTypeOverrides(targetSeedFeedId, stopTypeOverrides);
      }

      if (compactTrips.length === 0 && !this.stopped) {
        console.warn(`[ScheduleWorker] ${src.id}: 0 corse ricostruite da stop_times`);
      }
      if (compactTrips.length > 0 && !this.stopped) {
        const tripsById = new Map<string, CompactScheduledTrip>();
        for (const t of compactTrips) {
          tripsById.set(t.tripId, t);
        }
        const loadedFeed: LoadedScheduleFeed = {
          cfg: src,
          idx,
          trips: compactTrips,
          tripsById,
          stopArrivals,
          rtUpdates: new Map(),
        };
        this.scheduleFeeds.push(loadedFeed);
        console.log(
          `[ScheduleWorker] Caricato ${src.id}: ${compactTrips.length} corse attive oggi`,
        );
        if (src.tripUpdatesUrl) {
          void this.refreshScheduleFeedRt(loadedFeed);
        }
        this.emitActiveScheduledVehicles();
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[ScheduleWorker] Impossibile caricare ${src.id}: ${msg}`);
    }
  }

  private getScheduledTripStopTimes(sourceId: string, tripId: string) {
    const wFeed = this.windowedFeeds.find((f) => f.cfg.id === sourceId);
    if (wFeed) {
      const wt = wFeed.windowTripsById.get(tripId);
      if (wt) {
        const rows: Array<{ stopId: string; sequence: number; arrivalSec?: number }> = [];
        for (let i = 0; i < wt.stopIds.length; i++) {
          rows.push({
            stopId: wt.stopIds[i],
            sequence: i + 1,
            arrivalSec: wt.stopSecs[i],
          });
        }
        return rows;
      }
      return this.routeService.getSqliteStore().getTripStopTimes(wFeed.sqliteFeedId, tripId);
    }
    const feed = this.scheduleFeeds.find((f) => f.cfg.id === sourceId);
    const trip = feed?.tripsById.get(tripId);
    if (!trip) return null;
    const rows: Array<{ stopId: string; sequence: number; arrivalSec?: number }> = [];
    for (let i = 0; i < trip.stopIds.length; i++) {
      rows.push({
        stopId: trip.stopIds[i],
        sequence: i + 1,
        arrivalSec: trip.stopSecs[i],
      });
    }
    return rows;
  }

  private getScheduledStopArrivals(
    scheduleFeedId: string,
    stopId: string,
    nowMs: number,
  ): StopArrivalInfo[] {
    const wFeed = this.windowedFeeds.find((f) => f.cfg.id === scheduleFeedId);
    if (wFeed) {
      const sqliteStore = this.routeService.getSqliteStore();
      const map = sqliteStore.getStopsArrivals(wFeed.sqliteFeedId, new Set([stopId]));
      const byTrip = map?.get(stopId);
      if (!byTrip || byTrip.size === 0) return [];
      const { yyyymmdd, weekdayIdx, secOfDay } = getZonedClock(wFeed.agencyTimezone, nowMs);
      const isLiveWindow = Math.abs(nowMs - Date.now()) < 5 * 3600_000;
      let activeSvcs: Set<string> | null;
      if (wFeed.activeDateKey === yyyymmdd) {
        activeSvcs = wFeed.activeServices.size > 0 ? wFeed.activeServices : null;
      } else {
        if (!wFeed.activeServicesByDate) {
          wFeed.activeServicesByDate = new Map();
        }
        if (wFeed.activeServicesByDate.has(yyyymmdd)) {
          activeSvcs = wFeed.activeServicesByDate.get(yyyymmdd) ?? null;
        } else {
          const fetched = sqliteStore.getActiveServiceIdsWithWeekdayFallback(
            wFeed.sqliteFeedId,
            yyyymmdd,
            weekdayIdx,
          );
          if (wFeed.activeServicesByDate.size >= 8) {
            const oldestKey = wFeed.activeServicesByDate.keys().next().value;
            if (oldestKey !== undefined) wFeed.activeServicesByDate.delete(oldestKey);
          }
          wFeed.activeServicesByDate.set(yyyymmdd, fetched);
          activeSvcs = fetched;
        }
      }
      const checkAfterMidnight = secOfDay < 12_600 ? secOfDay + 86_400 : secOfDay;
      const candidateTripIds: string[] = [];
      for (const [tripId, arr] of byTrip) {
        if (arr.sec < 0 || arr.sec > 108_000) continue;
        candidateTripIds.push(tripId);
      }
      const tripMetaMap = sqliteStore.getBatchTripMeta(wFeed.sqliteFeedId, candidateTripIds);
      const results: Array<{ arrival: StopArrivalInfo; sortSec: number; isPassed: boolean }> = [];
      for (const tripId of candidateTripIds) {
        const arr = byTrip.get(tripId)!;
        const tripMeta = tripMetaMap.get(tripId);
        if (!tripMeta) continue;
        if (
          activeSvcs &&
          activeSvcs.size > 0 &&
          tripMeta.serviceId &&
          !activeSvcs.has(tripMeta.serviceId)
        ) {
          continue;
        }
        if (wFeed.allowedRouteIds && !wFeed.allowedRouteIds.has(tripMeta.routeId)) {
          continue;
        }
        const rMeta = wFeed.routes.get(tripMeta.routeId);
        const classified = resolveScheduledRouteType(
          wFeed.cfg,
          tripMeta.routeId,
          (rMeta?.shortName || tripMeta.routeId).trim(),
          rMeta?.routeType !== undefined ? String(rMeta.routeType) : '',
        );
        if (!classified) continue;

        const useYesterdayPostMidnight =
          checkAfterMidnight !== secOfDay &&
          arr.sec >= checkAfterMidnight - 1_800 &&
          arr.sec >= 86_400;
        const deltaSec = useYesterdayPostMidnight
          ? arr.sec - (secOfDay + 86_400)
          : arr.sec - secOfDay;
        const schedMs = nowMs + deltaSec * 1000;
        const rt = isLiveWindow ? wFeed.rtUpdates.get(tripId) : undefined;
        const delaySec = typeof rt?.delaySec === 'number' ? rt.delaySec : 0;
        const realMs = schedMs + delaySec * 1000;
        const vid = `${wFeed.cfg.id}:${tripId}`;
        const isActive = isLiveWindow && this.store.get(vid) !== undefined;
        const isPassed = (realMs - nowMs) / 1000 < -60;

        results.push({
          sortSec: arr.sec + delaySec,
          isPassed,
          arrival: {
            tripId,
            vehicleId: isActive ? vid : undefined,
            vehicleType: classified.type,
            line: classified.cleanRoute || (classified.type === 'metro' ? 'M1' : 'Linea'),
            operator: wFeed.cfg.operator,
            source: wFeed.cfg.id,
            destination: tripMeta.headsign || undefined,
            stopId,
            scheduledTimeMs: schedMs,
            realTimeMs: realMs,
            delaySec,
            isCancelled: isLiveWindow ? rt?.isCancelled || undefined : undefined,
            isLive: isLiveWindow && (isActive || Boolean(rt)),
            isPassed,
          },
        });
      }
      results.sort((a, b) => {
        if (a.isPassed !== b.isPassed) return a.isPassed ? 1 : -1;
        return a.sortSec - b.sortSec;
      });
      return results.slice(0, 500).map((r) => r.arrival);
    }

    const feed = this.scheduleFeeds.find((f) => f.cfg.id === scheduleFeedId);
    if (!feed) return [];
    const entries = feed.stopArrivals.get(stopId);
    if (!entries || entries.length === 0) return [];

    const { secOfDay } = getZonedClock(feed.idx.agencyTimezone, nowMs);
    const isLiveWindow = Math.abs(nowMs - Date.now()) < 5 * 3600_000;
    const checkAfterMidnight = secOfDay < 12_600 ? secOfDay + 86_400 : secOfDay;

    const results: Array<{ arrival: StopArrivalInfo; sortSec: number; isPassed: boolean }> = [];
    for (const item of entries) {
      if (item.sec < 0 || item.sec > 108_000) continue;

      const trip = feed.trips[item.tripIdx];
      const useYesterdayPostMidnight =
        checkAfterMidnight !== secOfDay && item.sec >= checkAfterMidnight - 1_800 && item.sec >= 86_400;
      const deltaSec = useYesterdayPostMidnight
        ? item.sec - (secOfDay + 86_400)
        : item.sec - secOfDay;
      const schedMs = nowMs + deltaSec * 1000;
      const rt = isLiveWindow ? feed.rtUpdates.get(trip.tripId) : undefined;
      const delaySec = typeof rt?.delaySec === 'number' ? rt.delaySec : 0;
      const realMs = schedMs + delaySec * 1000;
      const vid = `${feed.cfg.id}:${trip.tripId}`;
      const isActive = isLiveWindow && this.store.get(vid) !== undefined;
      const isPassed = (realMs - nowMs) / 1000 < -60;

      results.push({
        sortSec: item.sec + delaySec,
        isPassed,
        arrival: {
          tripId: trip.tripId,
          vehicleId: isActive ? vid : undefined,
          vehicleType: trip.vehicleType,
          line: trip.shortName || (trip.vehicleType === 'metro' ? 'M1' : 'Linea'),
          operator: feed.cfg.operator,
          source: feed.cfg.id,
          destination: trip.headsign || undefined,
          stopId,
          scheduledTimeMs: schedMs,
          realTimeMs: realMs,
          delaySec,
          isCancelled: isLiveWindow ? rt?.isCancelled || undefined : undefined,
          isLive: isLiveWindow && (isActive || Boolean(rt)),
          isPassed,
        },
      });
    }

    results.sort((a, b) => {
      if (a.isPassed !== b.isPassed) return a.isPassed ? 1 : -1;
      return a.sortSec - b.sortSec;
    });
    return results.slice(0, 500).map((r) => r.arrival);
  }

  private emitActiveScheduledVehicles(): void {
    if (this.stopped || (this.scheduleFeeds.length === 0 && this.windowedFeeds.length === 0)) return;

    const now = Date.now();
    const batch: VehicleRecord[] = [];
    const activeTripKeys = new Set<string>();
    const sqliteStore = this.routeService.getSqliteStore();

    const emitFromSource = (params: {
      cfg: TransitFeedConfig;
      agencyTimezone?: string;
      trips: CompactScheduledTrip[];
      getStop: (sid: string) => { lat: number; lon: number } | undefined;
      rtUpdates: Map<string, ScheduledRtUpdate>;
      feed?: LoadedScheduleFeed;
      wFeed?: WindowedScheduleFeed;
    }) => {
      const { secOfDay } = getZonedClock(params.agencyTimezone, now);
      const afterMidnightSec = secOfDay < 12_600 ? secOfDay + 86_400 : secOfDay;
      const maxSurface = params.cfg.schedule?.maxSurfaceVehicles ?? 800;
      let nonMetroCount = 0;

      for (const trip of params.trips) {
        const rt = params.rtUpdates.get(trip.tripId);
        if (rt?.isCancelled) continue;
        const delayOffsetSec = typeof rt?.delaySec === 'number' ? rt.delaySec : 0;
        const shiftedNow = secOfDay - delayOffsetSec;
        const shiftedAfterMidnight = afterMidnightSec - delayOffsetSec;

        let activeSec = shiftedNow;
        if (shiftedNow < trip.startSec || shiftedNow > trip.endSec) {
          if (
            afterMidnightSec !== secOfDay &&
            shiftedAfterMidnight >= trip.startSec &&
            shiftedAfterMidnight <= trip.endSec
          ) {
            activeSec = shiftedAfterMidnight;
          } else {
            continue;
          }
        }

        if (trip.vehicleType !== 'metro') {
          if (nonMetroCount >= maxSurface) continue;
          nonMetroCount++;
        }

        let segIdx = 0;
        while (segIdx + 1 < trip.stopSecs.length && trip.stopSecs[segIdx + 1] < activeSec) {
          segIdx++;
        }
        const nextIdx = Math.min(trip.stopIds.length - 1, segIdx + 1);
        const sA = params.getStop(trip.stopIds[segIdx]);
        const sB = params.getStop(trip.stopIds[nextIdx]);
        if (!sA || !sB) continue;

        const tA = trip.stopSecs[segIdx];
        const tB = trip.stopSecs[nextIdx];
        const span = Math.max(1, tB - tA);
        const frac = Math.min(1, Math.max(0, (activeSec - tA) / span));

        const lat = sA.lat + (sB.lat - sA.lat) * frac;
        const lon = sA.lon + (sB.lon - sA.lon) * frac;
        const heading = computeBearingDegrees(sA.lat, sA.lon, sB.lat, sB.lon);
        const segDistM = haversineDistanceMeters(sA.lat, sA.lon, sB.lat, sB.lon);
        const maxSpeedMps = trip.vehicleType === 'train' ? 92 : trip.vehicleType === 'metro' ? 24 : 20;
        const computedSpeed =
          span > 1 && segDistM > 5
            ? Math.min(maxSpeedMps, Math.max(4, segDistM / span))
            : trip.vehicleType === 'metro'
              ? 11
              : trip.vehicleType === 'train'
                ? 36
                : 6.5;
        const vid = `${params.cfg.id}:${trip.tripId}`;

        activeTripKeys.add(vid);
        this.scheduledTripsByVehicleId.set(vid, { feed: params.feed, wFeed: params.wFeed, trip });

        const firstStop = trip.vehicleType === 'bus' ? params.getStop(trip.stopIds[0]) : undefined;
        const midStop =
          trip.vehicleType === 'bus'
            ? params.getStop(trip.stopIds[Math.floor(trip.stopIds.length / 2)])
            : undefined;
        const lastStop =
          trip.vehicleType === 'bus'
            ? params.getStop(trip.stopIds[trip.stopIds.length - 1])
            : undefined;
        const busSpanMeters = Math.max(
          firstStop && lastStop
            ? haversineDistanceMeters(firstStop.lat, firstStop.lon, lastStop.lat, lastStop.lon)
            : 0,
          firstStop && midStop
            ? haversineDistanceMeters(firstStop.lat, firstStop.lon, midStop.lat, midStop.lon)
            : 0,
        );
        const isLongDistanceBus =
          trip.vehicleType === 'bus' &&
          (busSpanMeters >= 25_000 ||
            /flixbus|itabus|marinobus|eurolines|blablabus|blablacar|regiojet|alsa|ouibus|megabus|sindbad|intercity/i.test(
              `${params.cfg.operator} ${params.cfg.id} ${params.cfg.city}`,
            ));

        batch.push({
          id: vid,
          type: trip.vehicleType,
          callsign: trip.callsign,
          lat,
          lon,
          altitude: 0,
          speed: computedSpeed,
          heading,
          updatedAt: now,
          meta: {
            operator: params.cfg.operator,
            city: params.cfg.city,
            routeId: trip.shortName,
            rawRouteId: trip.routeId,
            tripId: trip.tripId,
            stopId: trip.stopIds[nextIdx],
            isScheduled: !rt,
            ...(isLongDistanceBus ? { isLongDistance: true } : {}),
            source: params.cfg.id,
          },
        });
      }
    };

    for (const feed of this.scheduleFeeds) {
      emitFromSource({
        cfg: feed.cfg,
        agencyTimezone: feed.idx.agencyTimezone,
        trips: feed.trips,
        getStop: (sid) => feed.idx.stops.get(sid),
        rtUpdates: feed.rtUpdates,
        feed,
      });
    }

    for (const wFeed of this.windowedFeeds) {
      if (now - wFeed.lastWindowRefreshMs >= WINDOW_REFRESH_MS) {
        this.refreshWindowedFeed(wFeed, sqliteStore, now);
      }
      emitFromSource({
        cfg: wFeed.cfg,
        agencyTimezone: wFeed.agencyTimezone,
        trips: wFeed.windowTrips,
        getStop: (sid) => wFeed.windowStops.get(sid),
        rtUpdates: wFeed.rtUpdates,
        wFeed,
      });
    }

    for (const existingId of this.scheduledTripsByVehicleId.keys()) {
      if (!activeTripKeys.has(existingId)) {
        this.scheduledTripsByVehicleId.delete(existingId);
      }
    }

    if (batch.length > 0) {
      this.store.upsertBatch(batch);
    }
  }

  private getScheduledVehicleRoute(
    vehicle: VehicleRecord,
    trail: Array<[number, number]>,
  ): VehicleRouteDetails | null {
    const entry = this.scheduledTripsByVehicleId.get(vehicle.id);
    if (!entry) return null;

    const { feed, wFeed, trip } = entry;
    const tz = feed?.idx.agencyTimezone ?? wFeed?.agencyTimezone;
    const rtUpdates = feed?.rtUpdates ?? wFeed?.rtUpdates;
    const now = Date.now();
    const dayInfo = getZonedClock(tz, now);
    const rt = rtUpdates?.get(trip.tripId);
    const realDelaySec = typeof rt?.delaySec === 'number' ? rt.delaySec : undefined;
    const delayOffsetSec = realDelaySec ?? 0;
    const effectiveSec = dayInfo.secOfDay - delayOffsetSec;

    let nextIdx = trip.stopSecs.findIndex((sec) => sec >= effectiveSec);
    if (nextIdx < 0) nextIdx = trip.stopIds.length - 1;

    const allStops: RouteStopInfo[] = [];
    for (let i = 0; i < trip.stopIds.length; i++) {
      const st = feed ? feed.idx.stops.get(trip.stopIds[i]) : wFeed?.windowStops.get(trip.stopIds[i]);
      if (!st) continue;
      const stopSec = trip.stopSecs[i];
      const baseMidnight =
        stopSec >= 86_400 &&
        Math.abs(dayInfo.yesterdayMidnightEpochMs + stopSec * 1000 - now) <
          Math.abs(dayInfo.midnightEpochMs + stopSec * 1000 - now)
          ? dayInfo.yesterdayMidnightEpochMs
          : dayInfo.midnightEpochMs;
      const schedMs = baseMidnight + stopSec * 1000;
      const realMs = realDelaySec !== undefined ? schedMs + realDelaySec * 1000 : undefined;
      allStops.push({
        id: trip.stopIds[i],
        code: st.code,
        name: st.name,
        lat: st.lat,
        lon: st.lon,
        sequence: i + 1,
        arrivalTimeMs: realMs ?? schedMs,
        scheduledTimeMs: schedMs,
        realTimeMs: realMs,
        delaySec: realDelaySec,
        isPassed: i < nextIdx,
        isNext: i === nextIdx,
      });
    }

    let shape: Array<[number, number]> = [];
    if (feed && trip.shapeId) {
      const flat = feed.idx.shapes.get(trip.shapeId);
      if (flat) {
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
      }
    } else if (wFeed) {
      const ctx = this.routeService
        .getSqliteStore()
        .getTripContext(wFeed.sqliteFeedId, trip.tripId, trip.routeId, trip.shortName, 0, trip.routeId);
      if (ctx?.shape?.length) {
        shape = ctx.shape;
      }
    }
    if (shape.length === 0) {
      for (const st of allStops) shape.push([st.lat, st.lon]);
    }

    const routeLongName = feed
      ? feed.idx.routes.get(trip.routeId)?.longName || undefined
      : wFeed?.routes.get(trip.routeId)?.longName || undefined;

    return {
      vehicleId: vehicle.id,
      routeShortName: trip.shortName,
      routeLongName,
      destination:
        trip.headsign || (allStops.length > 0 ? allStops[allStops.length - 1].name : undefined),
      nextStop: allStops[nextIdx],
      previousStops: nextIdx > 0 ? allStops.slice(0, nextIdx) : [],
      upcomingStops: nextIdx >= 0 ? allStops.slice(nextIdx) : [],
      allStops,
      shape,
      trail,
      delaySec: realDelaySec,
      isCancelled: rt?.isCancelled || undefined,
      source: 'gtfs',
    };
  }
}
