import type { InMemorySpatialStore } from '../store/spatialStore.js';
import type {
  RouteStopInfo,
  StopArrivalInfo,
  VehicleRecord,
  VehicleRouteDetails,
  VehicleType,
} from '../types.js';
import type { RouteService } from '../services/routeService.js';
import { computeBearingDegrees } from '../utils/geo.js';
import {
  buildCompactGtfsIndex,
  forEachCsvRow,
  parseCsvLine,
  type CompactGtfsIndex,
} from '../utils/gtfsParser.js';
import {
  fetchSelectiveZipEntries,
  streamZipEntryLines,
} from '../utils/zipSelectiveExtractor.js';

interface ScheduleSourceConfig {
  id: string;
  operator: string;
  city: string;
  staticGtfsUrl: string;
  headers?: Record<string, string>;
  metroOnly: boolean;
}

interface CompactScheduledTrip {
  tripId: string;
  routeId: string;
  shortName: string;
  vehicleType: VehicleType;
  callsign: string;
  headsign: string;
  shapeId: string;
  startSec: number;
  endSec: number;
  stopIds: string[];
  stopSecs: Int32Array;
}

interface LoadedScheduleFeed {
  cfg: ScheduleSourceConfig;
  idx: CompactGtfsIndex;
  trips: CompactScheduledTrip[];
  stopArrivals: Map<string, Array<{ tripIdx: number; sec: number }>>;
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

const BUSONE_HEADERS: Record<string, string> = {
  'X-BusOne-Client': 'GlobalTransit3D/1.0',
  'X-BusOne-Use': 'non-commercial',
};

const TFL_TUBE_LINES = [
  'bakerloo',
  'central',
  'circle',
  'district',
  'hammersmith-city',
  'jubilee',
  'metropolitan',
  'northern',
  'piccadilly',
  'victoria',
  'elizabeth',
  'dlr',
];

const SCHEDULE_SOURCES: ScheduleSourceConfig[] = [
  {
    id: 'milano-atm',
    operator: 'ATM Milano (Orario / Stimato)',
    city: 'Milano',
    staticGtfsUrl:
      'https://dati.comune.milano.it/dataset/ae3f3db9-de61-45b7-94e7-9395c0e3ef53/resource/6251f156-4c74-4a0b-904e-01bcb701a686/download/gtfs.zip',
    metroOnly: false,
  },
  {
    id: 'torino-metro',
    operator: 'GTT Metro Torino (Stimato)',
    city: 'Torino',
    staticGtfsUrl: 'https://proxy.busone.app/gtt/gtfs.zip',
    headers: BUSONE_HEADERS,
    metroOnly: true,
  },
  {
    id: 'roma-metro',
    operator: 'ATAC Metro Roma (Stimato)',
    city: 'Roma',
    staticGtfsUrl: 'https://romamobilita.it/sites/default/files/rome_static_gtfs.zip',
    metroOnly: true,
  },
];

function getRomeDayInfo(now = new Date()): { yyyymmdd: string; weekdayIdx: number; secOfDay: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Rome',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
  const parts = fmt.formatToParts(now);
  const map: Record<string, string> = {};
  for (const p of parts) map[p.type] = p.value;

  const yyyymmdd = `${map.year}${map.month}${map.day}`;
  const weekdayMap: Record<string, number> = {
    Mon: 0,
    Tue: 1,
    Wed: 2,
    Thu: 3,
    Fri: 4,
    Sat: 5,
    Sun: 6,
  };
  const h = Number(map.hour) % 24;
  const m = Number(map.minute);
  const s = Number(map.second);
  return {
    yyyymmdd,
    weekdayIdx: weekdayMap[map.weekday] ?? 0,
    secOfDay: h * 3600 + m * 60 + s,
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

function classifyScheduledRoute(
  sourceId: string,
  routeId: string,
  shortName: string,
  routeTypeStr: string,
): VehicleType | null {
  const rt = Number(routeTypeStr);
  const upperShort = shortName.trim().toUpperCase();
  const upperId = routeId.trim().toUpperCase();

  if (sourceId === 'torino-metro') {
    if (
      rt === 1 ||
      upperShort === 'M1' ||
      upperShort.startsWith('METRO') ||
      upperId.includes('METRO')
    ) {
      return 'metro';
    }
    return null;
  }
  if (sourceId === 'roma-metro') {
    if (rt === 1 || ['MEA', 'MEB', 'MEB1', 'MEC', 'A', 'B', 'B1', 'C'].includes(upperShort) || ['MEA', 'MEB', 'MEB1', 'MEC'].includes(upperId)) {
      return 'metro';
    }
    return null;
  }

  // Milano ATM (`route_type`: 0=tram, 1=metro, 3=bus, 2=rail)
  if (rt === 1 || /^M[1-5]$/i.test(upperShort)) return 'metro';
  if (rt === 0) return 'tram';
  if (rt === 3 || rt === 11) return 'bus';
  return null;
}

export class MetroAndMilanoWorker {
  private readonly store: InMemorySpatialStore;
  private readonly routeService: RouteService;
  private readonly scheduleFeeds: LoadedScheduleFeed[] = [];
  private readonly scheduledTripsByVehicleId = new Map<
    string,
    { feed: LoadedScheduleFeed; trip: CompactScheduledTrip }
  >();

  private readonly tflStations = new Map<string, TflStationMeta>();
  private readonly tflLineStations = new Map<string, string[]>();
  private readonly tflRoutesByVehicleId = new Map<string, TflTrackedRoute>();
  private tflStationsLoaded = false;

  private schedTimer?: NodeJS.Timeout;
  private tflTimer?: NodeJS.Timeout;
  private isPollingTfl = false;
  private stopped = false;

  constructor(store: InMemorySpatialStore, routeService: RouteService) {
    this.store = store;
    this.routeService = routeService;

    // Register live route providers for TfL London & Scheduled Metro/Milano trips
    this.routeService.registerLiveRouteProvider('london-tfl', (vehicle, trail) =>
      this.getTflVehicleRoute(vehicle, trail),
    );
    for (const src of SCHEDULE_SOURCES) {
      this.routeService.registerLiveRouteProvider(src.id, (vehicle, trail) =>
        this.getScheduledVehicleRoute(vehicle, trail),
      );
      this.routeService.registerScheduledStopProvider(src.id, (stopId, _feedId, nowMs) =>
        this.getScheduledStopArrivals(src.id, stopId, nowMs),
      );
    }
    // Map GTT Torino & ATAC Roma stop queries to their Metro schedules too
    this.routeService.registerScheduledStopProvider('torino-gtt', (stopId, _feedId, nowMs) =>
      this.getScheduledStopArrivals('torino-metro', stopId, nowMs),
    );
    this.routeService.registerScheduledStopProvider('roma-atac', (stopId, _feedId, nowMs) =>
      this.getScheduledStopArrivals('roma-metro', stopId, nowMs),
    );
  }

  start(): void {
    this.stopped = false;
    console.log('[MetroWorker] Avvio feed metro real-time (Londra TfL) + ATM Milano / Metro Torino & Roma');

    void this.initTfl();
    this.tflTimer = setInterval(() => {
      void this.pollTflArrivals();
    }, 18_000);
    this.tflTimer.unref();

    void this.initScheduleFeeds();
    this.schedTimer = setInterval(() => {
      this.emitActiveScheduledVehicles();
    }, 10_000);
    this.schedTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.tflTimer) {
      clearInterval(this.tflTimer);
      this.tflTimer = undefined;
    }
    if (this.schedTimer) {
      clearInterval(this.schedTimer);
      this.schedTimer = undefined;
    }
  }

  private async initTfl(): Promise<void> {
    try {
      for (let i = 0; i < TFL_TUBE_LINES.length; i += 4) {
        if (this.stopped) return;
        const batch = TFL_TUBE_LINES.slice(i, i + 4);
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
            const lineIds: string[] = [];
            for (const sp of list) {
              const id = sp.naptanId || sp.id;
              if (!id || typeof sp.lat !== 'number' || typeof sp.lon !== 'number') continue;
              this.tflStations.set(id, {
                id,
                name: (sp.commonName || id).replace(/\s+Underground Station$/i, ''),
                lat: sp.lat,
                lon: sp.lon,
              });
              lineIds.push(id);
            }
            if (lineIds.length > 0) this.tflLineStations.set(line, lineIds);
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
    this.isPollingTfl = true;

    try {
      const url = `https://api.tfl.gov.uk/Line/${TFL_TUBE_LINES.join(',')}/Arrivals`;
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

      for (const [key, list] of byTrain) {
        list.sort((a, b) => (a.timeToStation ?? 9999) - (b.timeToStation ?? 9999));
        const next = list[0];
        const stNext = next.naptanId ? this.tflStations.get(next.naptanId) : undefined;
        if (!stNext) continue;

        let lat = stNext.lat;
        let lon = stNext.lon;
        let heading = 0;

        // Interpolate slightly upstream if a subsequent station exists so trains visibly travel in direction
        const second = list[1]?.naptanId ? this.tflStations.get(list[1].naptanId) : undefined;
        if (second) {
          heading = computeBearingDegrees(stNext.lat, stNext.lon, second.lat, second.lon);
          const fracBack = Math.min(0.45, Math.max(0.02, (next.timeToStation ?? 0) / 180));
          lat = stNext.lat - (second.lat - stNext.lat) * fracBack;
          lon = stNext.lon - (second.lon - stNext.lon) * fracBack;
        }

        const vid = `london-tfl:${key}`;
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
    await Promise.all(
      SCHEDULE_SOURCES.map(async (src) => {
        if (this.stopped) return;
        try {
          const files = await fetchSelectiveZipEntries(
            src.staticGtfsUrl,
            ['routes.txt', 'stops.txt', 'trips.txt', 'calendar.txt', 'calendar_dates.txt', 'shapes.txt'],
            src.headers ?? {},
            28_000,
          );
          if (files.size === 0) return;

          const { yyyymmdd, weekdayIdx } = getRomeDayInfo();
          const activeServices = computeActiveServices(
            files.get('calendar.txt'),
            files.get('calendar_dates.txt'),
            yyyymmdd,
            weekdayIdx,
          );

          const routeTypes = new Map<string, string>();
          forEachCsvRow(files.get('routes.txt'), (h, row) => {
            const rid = (row[h.get('route_id') ?? -1] || '').trim();
            const rtype = (row[h.get('route_type') ?? -1] || '').trim();
            if (rid) routeTypes.set(rid, rtype);
          });

          const idx = buildCompactGtfsIndex(files);
          if (src.id === 'milano-atm') {
            this.routeService.registerFeeds([
              {
                id: 'milano-atm',
                operator: 'ATM Milano',
                city: 'Milano',
                url: src.staticGtfsUrl,
                staticGtfsUrl: src.staticGtfsUrl,
                defaultType: 'tram',
              },
            ]);
            this.routeService.seedStaticIndex('milano-atm', idx);
          } else if (src.id === 'torino-metro') {
            // Seed metro routes onto routeService so GTT shapes & stops always resolve even standalone
            this.routeService.registerFeeds([
              {
                id: 'torino-metro',
                operator: 'GTT Metro Torino',
                city: 'Torino',
                url: src.staticGtfsUrl,
                staticGtfsUrl: src.staticGtfsUrl,
                defaultType: 'metro',
              },
            ]);
            this.routeService.seedStaticIndex('torino-metro', idx);
          }

          const targetTrips = new Map<
            string,
            {
              routeId: string;
              shortName: string;
              vehicleType: VehicleType;
              headsign: string;
              shapeId: string;
              stops: Array<{ stopId: string; seq: number; sec: number }>;
            }
          >();

          forEachCsvRow(files.get('trips.txt'), (h, row) => {
            const tid = (row[h.get('trip_id') ?? -1] || '').trim();
            const rid = (row[h.get('route_id') ?? -1] || '').trim();
            const sid = (row[h.get('service_id') ?? -1] || '').trim();
            if (!tid || !rid) return;
            if (activeServices.size > 0 && sid && !activeServices.has(sid)) return;

            const rMeta = idx.routes.get(rid);
            const shortName = (rMeta?.shortName || rid).trim();
            const vType = classifyScheduledRoute(
              src.id,
              rid,
              shortName,
              routeTypes.get(rid) || '',
            );
            if (!vType) return;

            targetTrips.set(tid, {
              routeId: rid,
              shortName: shortName.replace(/U$/i, ''),
              vehicleType: vType,
              headsign: (row[h.get('trip_headsign') ?? -1] || '').trim(),
              shapeId: (row[h.get('shape_id') ?? -1] || '').trim(),
              stops: [],
            });
          });

          files.clear();

          if (targetTrips.size === 0) return;

          let tripCol = -1;
          let stopCol = -1;
          let seqCol = -1;
          let arrCol = -1;
          let depCol = -1;

          await streamZipEntryLines(
            src.staticGtfsUrl,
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
            45_000,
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
            const typeLabel =
              t.vehicleType === 'metro' ? 'Metro' : t.vehicleType === 'tram' ? 'Tram' : 'Linea';
            compactTrips.push({
              tripId,
              routeId: t.routeId,
              shortName: t.shortName,
              vehicleType: t.vehicleType,
              callsign: `${typeLabel} ${t.shortName}`,
              headsign: t.headsign,
              shapeId: t.shapeId,
              startSec: stopSecs[0],
              endSec: stopSecs[stopSecs.length - 1],
              stopIds,
              stopSecs,
            });
          }

          compactTrips.sort((a, b) => modePriority[a.vehicleType] - modePriority[b.vehicleType]);

          const stopArrivals = new Map<string, Array<{ tripIdx: number; sec: number }>>();
          for (let ti = 0; ti < compactTrips.length; ti++) {
            const trip = compactTrips[ti];
            for (let si = 0; si < trip.stopIds.length; si++) {
              const sId = trip.stopIds[si];
              let list = stopArrivals.get(sId);
              if (!list) {
                list = [];
                stopArrivals.set(sId, list);
              }
              list.push({ tripIdx: ti, sec: trip.stopSecs[si] });
            }
          }

          if (compactTrips.length > 0) {
            this.scheduleFeeds.push({ cfg: src, idx, trips: compactTrips, stopArrivals });
            console.log(
              `[MetroWorker] Caricato ${src.id}: ${compactTrips.length} corse attive oggi`,
            );
            this.emitActiveScheduledVehicles();
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn(`[MetroWorker] Impossibile caricare ${src.id}: ${msg}`);
        }
      }),
    );
  }

  private getScheduledStopArrivals(
    scheduleFeedId: string,
    stopId: string,
    nowMs: number,
  ): StopArrivalInfo[] {
    const feed = this.scheduleFeeds.find((f) => f.cfg.id === scheduleFeedId);
    if (!feed) return [];
    const entries = feed.stopArrivals.get(stopId);
    if (!entries || entries.length === 0) return [];

    const { secOfDay } = getRomeDayInfo(new Date(nowMs));
    const checkAfterMidnight = secOfDay < 12_600 ? secOfDay + 86_400 : secOfDay;
    const minWindowSec = secOfDay - 90;
    const maxWindowSec = secOfDay + 45 * 60;

    const results: Array<{ arrival: StopArrivalInfo; sortSec: number }> = [];
    for (const item of entries) {
      let matchedSec = item.sec;
      if (item.sec < minWindowSec || item.sec > maxWindowSec) {
        if (
          checkAfterMidnight !== secOfDay &&
          item.sec >= checkAfterMidnight - 90 &&
          item.sec <= checkAfterMidnight + 45 * 60
        ) {
          matchedSec = item.sec;
        } else {
          continue;
        }
      }

      const trip = feed.trips[item.tripIdx];
      const deltaSec =
        matchedSec >= 86_400 && secOfDay < 12_600
          ? matchedSec - (secOfDay + 86_400)
          : matchedSec - secOfDay;
      const arrivalMs = nowMs + deltaSec * 1000;
      const vid = `${feed.cfg.id}:${trip.tripId}`;
      const isActive = this.store.get(vid) !== undefined;

      results.push({
        sortSec: deltaSec,
        arrival: {
          tripId: trip.tripId,
          vehicleId: isActive ? vid : undefined,
          vehicleType: trip.vehicleType,
          line: trip.shortName || (trip.vehicleType === 'metro' ? 'M1' : 'Linea'),
          destination: trip.headsign || undefined,
          stopId,
          scheduledTimeMs: arrivalMs,
          realTimeMs: arrivalMs,
          delaySec: 0,
          isLive: isActive,
          isPassed: deltaSec < -30,
        },
      });
    }

    results.sort((a, b) => a.sortSec - b.sortSec);
    return results.slice(0, 18).map((r) => r.arrival);
  }

  private emitActiveScheduledVehicles(): void {
    if (this.stopped || this.scheduleFeeds.length === 0) return;

    const { secOfDay } = getRomeDayInfo();
    const afterMidnightSec = secOfDay < 12_600 ? secOfDay + 86_400 : secOfDay;
    const now = Date.now();
    const batch: VehicleRecord[] = [];

    for (const feed of this.scheduleFeeds) {
      let nonMetroCount = 0;

      for (const trip of feed.trips) {
        let activeSec = secOfDay;
        if (secOfDay < trip.startSec || secOfDay > trip.endSec) {
          if (
            afterMidnightSec !== secOfDay &&
            afterMidnightSec >= trip.startSec &&
            afterMidnightSec <= trip.endSec
          ) {
            activeSec = afterMidnightSec;
          } else {
            continue;
          }
        }

        // Never drop active metro trains; cap only surface bus/tram fleet smoothly
        if (trip.vehicleType !== 'metro') {
          if (nonMetroCount >= 1100) continue;
          nonMetroCount++;
        }

        let segIdx = 0;
        while (segIdx + 1 < trip.stopSecs.length && trip.stopSecs[segIdx + 1] < activeSec) {
          segIdx++;
        }
        const nextIdx = Math.min(trip.stopIds.length - 1, segIdx + 1);
        const sA = feed.idx.stops.get(trip.stopIds[segIdx]);
        const sB = feed.idx.stops.get(trip.stopIds[nextIdx]);
        if (!sA || !sB) continue;

        const tA = trip.stopSecs[segIdx];
        const tB = trip.stopSecs[nextIdx];
        const span = Math.max(1, tB - tA);
        const frac = Math.min(1, Math.max(0, (activeSec - tA) / span));

        const lat = sA.lat + (sB.lat - sA.lat) * frac;
        const lon = sA.lon + (sB.lon - sA.lon) * frac;
        const heading = computeBearingDegrees(sA.lat, sA.lon, sB.lat, sB.lon);
        const vid = `${feed.cfg.id}:${trip.tripId}`;

        this.scheduledTripsByVehicleId.set(vid, { feed, trip });

        batch.push({
          id: vid,
          type: trip.vehicleType,
          callsign: trip.callsign,
          lat,
          lon,
          altitude: 0,
          speed: trip.vehicleType === 'metro' ? 11 : 6.5,
          heading,
          updatedAt: now,
          meta: {
            operator: feed.cfg.operator,
            city: feed.cfg.city,
            routeId: trip.shortName,
            rawRouteId: trip.routeId,
            tripId: trip.tripId,
            stopId: trip.stopIds[nextIdx],
            isScheduled: true,
            source: feed.cfg.id,
          },
        });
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

    const { feed, trip } = entry;
    const { secOfDay } = getRomeDayInfo();
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    const baseMs = midnight.getTime();

    let nextIdx = trip.stopSecs.findIndex((sec) => sec >= secOfDay);
    if (nextIdx < 0) nextIdx = trip.stopIds.length - 1;

    const allStops: RouteStopInfo[] = [];
    for (let i = 0; i < trip.stopIds.length; i++) {
      const st = feed.idx.stops.get(trip.stopIds[i]);
      if (!st) continue;
      const etaMs = baseMs + trip.stopSecs[i] * 1000;
      allStops.push({
        id: trip.stopIds[i],
        code: st.code,
        name: st.name,
        lat: st.lat,
        lon: st.lon,
        sequence: i + 1,
        arrivalTimeMs: etaMs,
        scheduledTimeMs: etaMs,
        realTimeMs: etaMs,
        delaySec: 0,
        isPassed: i < nextIdx,
        isNext: i === nextIdx,
      });
    }

    const shape: Array<[number, number]> = [];
    if (trip.shapeId) {
      const flat = feed.idx.shapes.get(trip.shapeId);
      if (flat) {
        for (let i = 0; i < flat.length; i += 2) {
          shape.push([flat[i], flat[i + 1]]);
        }
      }
    }
    if (shape.length === 0) {
      for (const st of allStops) shape.push([st.lat, st.lon]);
    }

    return {
      vehicleId: vehicle.id,
      routeShortName: trip.shortName,
      routeLongName: feed.idx.routes.get(trip.routeId)?.longName || undefined,
      destination:
        trip.headsign || (allStops.length > 0 ? allStops[allStops.length - 1].name : undefined),
      nextStop: allStops[nextIdx],
      previousStops: nextIdx > 0 ? allStops.slice(0, nextIdx) : [],
      upcomingStops: nextIdx >= 0 ? allStops.slice(nextIdx) : [],
      allStops,
      shape,
      trail,
      delaySec: 0,
      source: 'gtfs',
    };
  }
}
