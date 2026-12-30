export interface GtfsRouteMeta {
  shortName: string;
  longName: string;
  routeType?: number;
  routeColor?: string;
}

export interface GtfsStopMeta {
  name: string;
  code?: string;
  desc?: string;
  lat: number;
  lon: number;
  locationType?: number;
  parentStation?: string;
  platformCode?: string;
  levelId?: string;
}

export interface GtfsLevelMeta {
  index: number;
  name?: string;
}

export interface GtfsPathwayEdge {
  toStopId: string;
  mode: number; // GTFS pathway_mode 1..7
  traversalTimeSec: number;
  lengthM?: number;
  stairCount?: number;
  isBidirectional: boolean;
}

export interface PathwayRouteResult {
  durationSec: number;
  distanceMeters: number;
  modes: number[];
  fromNodeId: string;
  toNodeId: string;
  source: 'gtfs_pathways';
}

export interface GtfsTripMeta {
  tripId?: string;
  routeId: string;
  headsign: string;
  shapeId: string;
  directionId: number;
  serviceId?: string;
}

export interface GtfsCalendarEntry {
  days: [boolean, boolean, boolean, boolean, boolean, boolean, boolean]; // Mon..Sun
  startDate: string; // YYYYMMDD
  endDate: string; // YYYYMMDD
}

export interface GtfsCalendarDateEntry {
  date: string; // YYYYMMDD
  exceptionType: number; // 1 = added, 2 = removed
}

export interface CompactGtfsIndex {
  routes: Map<string, GtfsRouteMeta>;
  stops: Map<string, GtfsStopMeta>;
  trips: Map<string, GtfsTripMeta>;
  /** Fallback lookup by `${routeId}:${directionId}` or `${routeId}` when live tripId is unscheduled */
  routeFallbackTrips: Map<string, GtfsTripMeta>;
  /** Compact interleaved [lat0, lon0, lat1, lon1, ...] polyline coordinates */
  shapes: Map<string, Float32Array>;
  /** Agency IANA timezone from agency.txt (defaults to Europe/Rome when missing) */
  agencyTimezone?: string;
  calendar?: Map<string, GtfsCalendarEntry>;
  calendarDates?: Map<string, GtfsCalendarDateEntry[]>;
  /** Stops served by metro (route_type 1 / 401 / 402) routes, when resolved */
  metroStopIds?: Set<string>;
  /** Whether routes.txt contains at least one metro route_type */
  hasMetroRoutes?: boolean;
  /** Optional GTFS levels.txt keyed by level_id */
  levels?: Map<string, GtfsLevelMeta>;
  /** Optional GTFS pathways.txt adjacency list keyed by from_stop_id */
  pathways?: Map<string, GtfsPathwayEdge[]>;
  /** Entrances (location_type=2) grouped by parent station_id */
  stationEntrances?: Map<string, string[]>;
  /** 0.05-degree spatial grid indexing stop_ids for O(visible cells) bbox queries */
  stopGrid?: Map<number, string[]>;
  createdAt: number;
}

const STOP_GRID_STEP_DEG = 0.05;
const STOP_GRID_LON_STRIDE = 7200; // 360 / 0.05

function stopGridCellKey(lat: number, lon: number): number {
  const latIdx = Math.floor((Math.max(-90, Math.min(89.999999, lat)) + 90) / STOP_GRID_STEP_DEG);
  const lonIdx = Math.floor((Math.max(-180, Math.min(179.999999, lon)) + 180) / STOP_GRID_STEP_DEG);
  return latIdx * STOP_GRID_LON_STRIDE + lonIdx;
}

export function queryStopsInBBoxFromIndex(
  idx: CompactGtfsIndex,
  minLat: number,
  maxLat: number,
  minLon: number,
  maxLon: number,
): Array<[string, GtfsStopMeta]> {
  const out: Array<[string, GtfsStopMeta]> = [];
  if (!idx.stopGrid || idx.stopGrid.size === 0 || maxLat - minLat > 2.5 || maxLon - minLon > 2.5) {
    for (const [stopId, meta] of idx.stops) {
      if (meta.lat >= minLat && meta.lat <= maxLat && meta.lon >= minLon && meta.lon <= maxLon) {
        out.push([stopId, meta]);
      }
    }
    return out;
  }

  const latStart = Math.floor((Math.max(-90, Math.min(89.999999, minLat)) + 90) / STOP_GRID_STEP_DEG);
  const latEnd = Math.floor((Math.max(-90, Math.min(89.999999, maxLat)) + 90) / STOP_GRID_STEP_DEG);
  const lonStart = Math.floor((Math.max(-180, Math.min(179.999999, minLon)) + 180) / STOP_GRID_STEP_DEG);
  const lonEnd = Math.floor((Math.max(-180, Math.min(179.999999, maxLon)) + 180) / STOP_GRID_STEP_DEG);

  for (let la = latStart; la <= latEnd; la++) {
    const rowBase = la * STOP_GRID_LON_STRIDE;
    for (let lo = lonStart; lo <= lonEnd; lo++) {
      const ids = idx.stopGrid.get(rowBase + lo);
      if (!ids) continue;
      for (let i = 0; i < ids.length; i++) {
        const stopId = ids[i];
        const meta = idx.stops.get(stopId);
        if (
          meta &&
          meta.lat >= minLat &&
          meta.lat <= maxLat &&
          meta.lon >= minLon &&
          meta.lon <= maxLon
        ) {
          out.push([stopId, meta]);
        }
      }
    }
  }
  return out;
}

export function parseCsvLine(line: string): string[] {
  if (line.indexOf('"') === -1) {
    return line.split(',');
  }
  const fields: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < line.length && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  fields.push(current);
  return fields;
}

export function forEachCsvRow(
  csvText: string | undefined,
  onRow: (headers: Map<string, number>, row: string[]) => void,
): void {
  if (!csvText) return;
  const cleaned = csvText.charCodeAt(0) === 0xfeff ? csvText.slice(1) : csvText;

  let lineStart = 0;
  let headerMap: Map<string, number> | null = null;

  for (let i = 0; i <= cleaned.length; i++) {
    if (i === cleaned.length || cleaned[i] === '\n') {
      let lineEnd = i;
      if (lineEnd > lineStart && cleaned[lineEnd - 1] === '\r') {
        lineEnd--;
      }
      if (lineEnd > lineStart) {
        const line = cleaned.slice(lineStart, lineEnd);
        const cols = parseCsvLine(line);
        if (!headerMap) {
          headerMap = new Map<string, number>();
          cols.forEach((h, idx) => headerMap!.set(h.trim(), idx));
        } else {
          onRow(headerMap, cols);
        }
      }
      lineStart = i + 1;
    }
  }
}

function getCol(headers: Map<string, number>, row: string[], name: string): string {
  const idx = headers.get(name);
  return idx !== undefined && idx < row.length ? row[idx].trim() : '';
}

export function buildCompactGtfsIndex(files: Map<string, string>): CompactGtfsIndex {
  const routes = new Map<string, GtfsRouteMeta>();
  const stops = new Map<string, GtfsStopMeta>();
  const trips = new Map<string, GtfsTripMeta>();
  const routeFallbackTrips = new Map<string, GtfsTripMeta>();

  let agencyTimezone: string | undefined;
  forEachCsvRow(files.get('agency.txt'), (h, row) => {
    if (agencyTimezone) return;
    const tz = getCol(h, row, 'agency_timezone');
    if (tz) agencyTimezone = tz;
  });

  let hasMetroRoutes = false;
  forEachCsvRow(files.get('routes.txt'), (h, row) => {
    const id = getCol(h, row, 'route_id');
    if (!id) return;
    const rawRouteType = getCol(h, row, 'route_type');
    const parsedRouteType = rawRouteType !== '' ? Number(rawRouteType) : NaN;
    const routeType = Number.isFinite(parsedRouteType) ? parsedRouteType : undefined;
    if (routeType === 1 || routeType === 401 || routeType === 402) {
      hasMetroRoutes = true;
    }
    const rawColor = getCol(h, row, 'route_color').replace('#', '');
    routes.set(id, {
      shortName: getCol(h, row, 'route_short_name'),
      longName: getCol(h, row, 'route_long_name'),
      routeType,
      routeColor: /^[0-9A-Fa-f]{6}$/.test(rawColor) ? `#${rawColor}` : undefined,
    });
  });

  forEachCsvRow(files.get('stops.txt'), (h, row) => {
    const id = getCol(h, row, 'stop_id');
    const lat = Number(getCol(h, row, 'stop_lat'));
    const lon = Number(getCol(h, row, 'stop_lon'));
    if (!id || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const code = getCol(h, row, 'stop_code') || undefined;
    const desc = getCol(h, row, 'stop_desc') || undefined;
    const rawLocType = getCol(h, row, 'location_type');
    const parsedLocType = rawLocType !== '' ? Number(rawLocType) : NaN;
    const locationType = Number.isFinite(parsedLocType) ? parsedLocType : undefined;
    const parentStation = getCol(h, row, 'parent_station') || undefined;
    const platformCode = getCol(h, row, 'platform_code') || undefined;
    const levelId = getCol(h, row, 'level_id') || undefined;
    stops.set(id, {
      name: getCol(h, row, 'stop_name') || id,
      code,
      desc,
      lat,
      lon,
      locationType,
      parentStation,
      platformCode,
      levelId,
    });
  });

  forEachCsvRow(files.get('trips.txt'), (h, row) => {
    const tripId = getCol(h, row, 'trip_id');
    const routeId = getCol(h, row, 'route_id');
    if (!tripId || !routeId) return;

    const meta: GtfsTripMeta = {
      tripId,
      routeId,
      headsign: getCol(h, row, 'trip_headsign'),
      shapeId: getCol(h, row, 'shape_id'),
      directionId: Number(getCol(h, row, 'direction_id') || 0),
      serviceId: getCol(h, row, 'service_id') || undefined,
    };
    trips.set(tripId, meta);

    const dirKey = `${routeId}:${meta.directionId}`;
    if (!routeFallbackTrips.has(dirKey) || (!routeFallbackTrips.get(dirKey)!.shapeId && meta.shapeId)) {
      routeFallbackTrips.set(dirKey, meta);
    }
    if (!routeFallbackTrips.has(routeId) || (!routeFallbackTrips.get(routeId)!.shapeId && meta.shapeId)) {
      routeFallbackTrips.set(routeId, meta);
    }

    const rMeta = routes.get(routeId);
    const shortUpper = rMeta?.shortName?.trim().toUpperCase();
    if (shortUpper) {
      const sDirKey = `sn:${shortUpper}:${meta.directionId}`;
      if (!routeFallbackTrips.has(sDirKey) || (!routeFallbackTrips.get(sDirKey)!.shapeId && meta.shapeId)) {
        routeFallbackTrips.set(sDirKey, meta);
      }
      const sKey = `sn:${shortUpper}`;
      if (!routeFallbackTrips.has(sKey) || (!routeFallbackTrips.get(sKey)!.shapeId && meta.shapeId)) {
        routeFallbackTrips.set(sKey, meta);
      }
    }
  });

  // Parse shapes.txt into sorted, gently simplified Float32Array polylines
  const rawShapes = new Map<string, Array<{ seq: number; lat: number; lon: number }>>();
  forEachCsvRow(files.get('shapes.txt'), (h, row) => {
    const shapeId = getCol(h, row, 'shape_id');
    if (!shapeId) return;
    const lat = Number(getCol(h, row, 'shape_pt_lat'));
    const lon = Number(getCol(h, row, 'shape_pt_lon'));
    const seq = Number(getCol(h, row, 'shape_pt_sequence') || 0);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;

    let arr = rawShapes.get(shapeId);
    if (!arr) {
      arr = [];
      rawShapes.set(shapeId, arr);
    }
    arr.push({ seq, lat, lon });
  });

  const shapes = new Map<string, Float32Array>();
  for (const [shapeId, pts] of rawShapes) {
    pts.sort((a, b) => a.seq - b.seq);
    // Cap at max 450 vertices per shape to keep RAM and network payloads feather-light
    const maxPts = 450;
    const sampled =
      pts.length <= maxPts
        ? pts
        : Array.from({ length: maxPts }, (_, i) =>
            i === maxPts - 1 ? pts[pts.length - 1] : pts[Math.floor((i * pts.length) / maxPts)],
          );

    const flat = new Float32Array(sampled.length * 2);
    for (let i = 0; i < sampled.length; i++) {
      flat[i * 2] = sampled[i].lat;
      flat[i * 2 + 1] = sampled[i].lon;
    }
    shapes.set(shapeId, flat);
  }
  rawShapes.clear();

  const calendar = new Map<string, GtfsCalendarEntry>();
  forEachCsvRow(files.get('calendar.txt'), (h, row) => {
    const sid = getCol(h, row, 'service_id');
    if (!sid) return;
    calendar.set(sid, {
      days: [
        getCol(h, row, 'monday') === '1',
        getCol(h, row, 'tuesday') === '1',
        getCol(h, row, 'wednesday') === '1',
        getCol(h, row, 'thursday') === '1',
        getCol(h, row, 'friday') === '1',
        getCol(h, row, 'saturday') === '1',
        getCol(h, row, 'sunday') === '1',
      ],
      startDate: getCol(h, row, 'start_date'),
      endDate: getCol(h, row, 'end_date'),
    });
  });

  const calendarDates = new Map<string, GtfsCalendarDateEntry[]>();
  forEachCsvRow(files.get('calendar_dates.txt'), (h, row) => {
    const sid = getCol(h, row, 'service_id');
    const date = getCol(h, row, 'date');
    const ex = Number(getCol(h, row, 'exception_type') || 0);
    if (!sid || !date) return;
    const arr = calendarDates.get(sid) || [];
    arr.push({ date, exceptionType: ex });
    calendarDates.set(sid, arr);
  });

  // Optional GTFS levels.txt & pathways.txt for exact indoor platform/interchange traversal timing
  const levels = new Map<string, GtfsLevelMeta>();
  forEachCsvRow(files.get('levels.txt'), (h, row) => {
    const levelId = getCol(h, row, 'level_id');
    const rawIdx = getCol(h, row, 'level_index');
    const levelIndex = Number(rawIdx);
    if (!levelId || !Number.isFinite(levelIndex)) return;
    const name = getCol(h, row, 'level_name') || undefined;
    levels.set(levelId, { index: levelIndex, name });
  });

  const pathways = new Map<string, GtfsPathwayEdge[]>();
  const addPathwayEdge = (fromId: string, edge: GtfsPathwayEdge) => {
    let list = pathways.get(fromId);
    if (!list) {
      list = [];
      pathways.set(fromId, list);
    }
    list.push(edge);
  };

  forEachCsvRow(files.get('pathways.txt'), (h, row) => {
    const fromStopId = getCol(h, row, 'from_stop_id');
    const toStopId = getCol(h, row, 'to_stop_id');
    if (!fromStopId || !toStopId || fromStopId === toStopId) return;

    const rawMode = Number(getCol(h, row, 'pathway_mode') || 1);
    const mode = Number.isFinite(rawMode) && rawMode >= 1 && rawMode <= 7 ? rawMode : 1;
    const isBidirectional = getCol(h, row, 'is_bidirectional') === '1';

    const rawLength = Number(getCol(h, row, 'length'));
    const lengthM = Number.isFinite(rawLength) && rawLength > 0 ? rawLength : undefined;

    const rawStairs = Number(getCol(h, row, 'stair_count'));
    const stairCount = Number.isFinite(rawStairs) && rawStairs > 0 ? rawStairs : undefined;

    const rawTime = Number(getCol(h, row, 'traversal_time'));
    let traversalTimeSec: number;
    if (Number.isFinite(rawTime) && rawTime > 0) {
      traversalTimeSec = Math.round(rawTime);
    } else if (lengthM !== undefined) {
      const speedMps =
        mode === 2
          ? 0.65
          : mode === 3
            ? 1.55
            : mode === 4
              ? 0.75
              : 1.25;
      traversalTimeSec = Math.max(
        5,
        Math.round(lengthM / speedMps) + (stairCount ? Math.round(stairCount * 0.9) : 0),
      );
    } else {
      const fromLvl = stops.get(fromStopId)?.levelId
        ? levels.get(stops.get(fromStopId)!.levelId!)?.index
        : undefined;
      const toLvl = stops.get(toStopId)?.levelId
        ? levels.get(stops.get(toStopId)!.levelId!)?.index
        : undefined;
      const levelDelta =
        fromLvl !== undefined && toLvl !== undefined ? Math.max(1, Math.abs(fromLvl - toLvl)) : 1;

      if (mode === 5) traversalTimeSec = 25 + levelDelta * 12; // Elevator wait + vertical travel
      else if (mode === 4) traversalTimeSec = 18 * levelDelta; // Escalator
      else if (mode === 2) traversalTimeSec = stairCount ? Math.max(10, Math.round(stairCount * 1.1)) : 22 * levelDelta;
      else if (mode === 6) traversalTimeSec = 10; // Fare gate
      else if (mode === 7) traversalTimeSec = 6; // Exit gate
      else traversalTimeSec = 18; // Default corridor / walkway
    }

    addPathwayEdge(fromStopId, {
      toStopId,
      mode,
      traversalTimeSec,
      lengthM,
      stairCount,
      isBidirectional,
    });
    if (isBidirectional) {
      addPathwayEdge(toStopId, {
        toStopId: fromStopId,
        mode,
        traversalTimeSec,
        lengthM,
        stairCount,
        isBidirectional,
      });
    }
  });

  const stationEntrances = new Map<string, string[]>();
  if (pathways.size > 0) {
    for (const [stopId, sm] of stops) {
      if (sm.locationType === 2 && sm.parentStation && pathways.has(stopId)) {
        let list = stationEntrances.get(sm.parentStation);
        if (!list) {
          list = [];
          stationEntrances.set(sm.parentStation, list);
        }
        list.push(stopId);
      }
    }
  }

  const stopGrid = new Map<number, string[]>();
  for (const [stopId, sm] of stops) {
    const key = stopGridCellKey(sm.lat, sm.lon);
    let list = stopGrid.get(key);
    if (!list) {
      list = [];
      stopGrid.set(key, list);
    }
    list.push(stopId);
  }

  return {
    routes,
    stops,
    trips,
    routeFallbackTrips,
    shapes,
    agencyTimezone,
    calendar: calendar.size > 0 ? calendar : undefined,
    calendarDates: calendarDates.size > 0 ? calendarDates : undefined,
    hasMetroRoutes,
    levels: levels.size > 0 ? levels : undefined,
    pathways: pathways.size > 0 ? pathways : undefined,
    stationEntrances: stationEntrances.size > 0 ? stationEntrances : undefined,
    stopGrid: stopGrid.size > 0 ? stopGrid : undefined,
    createdAt: Date.now(),
  };
}

const tzFmtCache = new Map<string, Intl.DateTimeFormat>();
const WD_MAP: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

function getTzParts(timeZone: string, epochMs: number) {
  try {
    let fmt = tzFmtCache.get(timeZone);
    if (!fmt) {
      fmt = new Intl.DateTimeFormat('en-GB', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        weekday: 'short',
        hour12: false,
      });
      if (tzFmtCache.size >= 64) {
        const oldest = tzFmtCache.keys().next().value;
        if (oldest !== undefined) tzFmtCache.delete(oldest);
      }
      tzFmtCache.set(timeZone, fmt);
    }
    const partsArr = fmt.formatToParts(new Date(epochMs));
    let year = '';
    let month = '';
    let day = '';
    let hourStr = '';
    let minStr = '';
    let secStr = '';
    let weekday = '';
    for (let i = 0; i < partsArr.length; i++) {
      const p = partsArr[i];
      if (p.type === 'year') year = p.value;
      else if (p.type === 'month') month = p.value;
      else if (p.type === 'day') day = p.value;
      else if (p.type === 'hour') hourStr = p.value;
      else if (p.type === 'minute') minStr = p.value;
      else if (p.type === 'second') secStr = p.value;
      else if (p.type === 'weekday') weekday = p.value;
    }
    const hour = Number(hourStr === '24' ? 0 : hourStr);
    const minute = Number(minStr);
    const second = Number(secStr);
    return {
      yyyymmdd: `${year}${month}${day}`,
      weekdayIdx: WD_MAP[weekday] ?? 0,
      secOfDay: hour * 3600 + minute * 60 + second,
    };
  } catch {
    const d = new Date(epochMs + 3600_000); // fallback UTC+1
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return {
      yyyymmdd: `${y}${m}${day}`,
      weekdayIdx: (d.getUTCDay() + 6) % 7,
      secOfDay: d.getUTCHours() * 3600 + d.getUTCMinutes() * 60 + d.getUTCSeconds(),
    };
  }
}

export interface ZonedDayInfo {
  today: string;
  yesterday: string;
  tomorrow: string;
  weekdayIdx: number; // 0=Mon..6=Sun
  yesterdayWeekdayIdx: number;
  tomorrowWeekdayIdx: number;
  midnightEpochMs: number;
  yesterdayMidnightEpochMs: number;
  tomorrowMidnightEpochMs: number;
}

export function getZonedDayInfo(timeZone: string | undefined, nowMs: number = Date.now()): ZonedDayInfo {
  const tz = timeZone || 'Europe/Rome';
  const nowSecMs = Math.floor(nowMs / 1000) * 1000;
  const cur = getTzParts(tz, nowSecMs);
  // GTFS spec "noon minus 12 hours" so DST 23h/25h transitions stay anchored identically throughout the day
  const computeMidnight = (anchorMs: number, anchorSecOfDay: number): number => {
    let noonMs = anchorMs + (43_200 - anchorSecOfDay) * 1000;
    const noonCheck = getTzParts(tz, noonMs);
    if (noonCheck.secOfDay !== 43_200) {
      noonMs += (43_200 - noonCheck.secOfDay) * 1000;
    }
    return noonMs - 43_200_000;
  };
  const midnightEpochMs = computeMidnight(nowSecMs, cur.secOfDay);
  const yestAnchorMs = midnightEpochMs - 12 * 3600_000;
  const yestProbe = getTzParts(tz, yestAnchorMs);
  const yesterdayMidnightEpochMs = computeMidnight(yestAnchorMs, yestProbe.secOfDay);
  const tomAnchorMs = midnightEpochMs + 36 * 3600_000;
  const tomProbe = getTzParts(tz, tomAnchorMs);
  const tomorrowMidnightEpochMs = computeMidnight(tomAnchorMs, tomProbe.secOfDay);
  return {
    today: cur.yyyymmdd,
    yesterday: yestProbe.yyyymmdd,
    tomorrow: tomProbe.yyyymmdd,
    weekdayIdx: cur.weekdayIdx,
    yesterdayWeekdayIdx: yestProbe.weekdayIdx,
    tomorrowWeekdayIdx: tomProbe.weekdayIdx,
    midnightEpochMs,
    yesterdayMidnightEpochMs,
    tomorrowMidnightEpochMs,
  };
}

/**
 * Returns active service_id Set for YYYYMMDD + weekday (0=Mon..6=Sun), or null
 * when neither calendar.txt nor calendar_dates.txt is present in the GTFS feed.
 */
export function getActiveServiceIdsForDate(
  index: CompactGtfsIndex,
  yyyymmdd: string,
  weekdayIdx: number,
): Set<string> | null {
  const hasCal = Boolean(index.calendar && index.calendar.size > 0);
  const hasDates = Boolean(index.calendarDates && index.calendarDates.size > 0);
  if (!hasCal && !hasDates) return null;

  const active = new Set<string>();
  if (index.calendar) {
    for (const [sid, c] of index.calendar) {
      if (yyyymmdd >= c.startDate && yyyymmdd <= c.endDate && c.days[weekdayIdx]) {
        active.add(sid);
      }
    }
  }
  if (index.calendarDates) {
    for (const [sid, list] of index.calendarDates) {
      for (const item of list) {
        if (item.date !== yyyymmdd) continue;
        if (item.exceptionType === 1) active.add(sid);
        else if (item.exceptionType === 2) active.delete(sid);
      }
    }
  }
  return active;
}

const ITALIAN_PUBLIC_HOLIDAYS = new Set([
  '0101', // Capodanno
  '0106', // Epifania
  '0425', // Liberazione
  '0501', // Festa dei Lavoratori
  '0602', // Festa della Repubblica
  '0815', // Ferragosto
  '1101', // Ognissanti
  '1208', // Immacolata
  '1225', // Natale
  '1226', // Santo Stefano
]);

function yyyymmddToUtcMs(d: string): number {
  const y = Number(d.slice(0, 4));
  const m = Number(d.slice(4, 6));
  const day = Number(d.slice(6, 8));
  return Date.UTC(y, m - 1, day);
}

function weekdayOfYyyymmdd(d: string): number {
  return (new Date(yyyymmddToUtcMs(d)).getUTCDay() + 6) % 7;
}

function daysDiffYyyymmdd(a: string, b: string): number {
  return Math.abs(yyyymmddToUtcMs(a) - yyyymmddToUtcMs(b)) / 86_400_000;
}

export function getFallbackWeekdayOrder(yyyymmdd: string, weekdayIdx: number): number[] {
  const mmdd = yyyymmdd.slice(4);
  const raw = ITALIAN_PUBLIC_HOLIDAYS.has(mmdd) ? [6, weekdayIdx, 0] : [weekdayIdx, 0, 6];
  return Array.from(new Set(raw));
}

/**
 * Returns active service_id Set for YYYYMMDD + weekday (0=Mon..6=Sun).
 * When strict calendar / calendar_dates matching returns an empty Set (e.g.
 * holiday exclusions or dates past static feed expiry), falls back to the
 * nearest matching weekday schedule from calendar.txt or calendar_dates.txt.
 * Returns null only when no usable calendar exists at all (never wipes trips).
 */
export function getActiveServiceIdsWithFallback(
  index: CompactGtfsIndex,
  yyyymmdd: string,
  weekdayIdx: number,
): Set<string> | null {
  const strict = getActiveServiceIdsForDate(index, yyyymmdd, weekdayIdx);
  if (strict === null || strict.size > 0) return strict;

  const order = getFallbackWeekdayOrder(yyyymmdd, weekdayIdx);

  if (index.calendar && index.calendar.size > 0) {
    for (const wd of order) {
      const matches: Array<{ sid: string; endMs: number }> = [];
      let maxEndMs = -Infinity;
      for (const [sid, c] of index.calendar) {
        if (!c.days[wd]) continue;
        const endMs = yyyymmddToUtcMs(c.endDate);
        matches.push({ sid, endMs });
        if (endMs > maxEndMs) maxEndMs = endMs;
      }
      if (matches.length > 0) {
        const bandFloorMs = maxEndMs - 14 * 86_400_000;
        const out = new Set<string>();
        for (const m of matches) {
          if (m.endMs >= bandFloorMs) out.add(m.sid);
        }
        if (out.size > 0) return out;
      }
    }
  }

  if (index.calendarDates && index.calendarDates.size > 0) {
    const byDate = new Map<string, Set<string>>();
    for (const [sid, list] of index.calendarDates) {
      for (const item of list) {
        if (item.exceptionType !== 1) continue;
        let s = byDate.get(item.date);
        if (!s) {
          s = new Set<string>();
          byDate.set(item.date, s);
        }
        s.add(sid);
      }
    }
    if (byDate.size > 0) {
      for (const wd of order) {
        let bestDate: string | null = null;
        let bestDiff = Infinity;
        for (const [date, svcs] of byDate) {
          if (svcs.size === 0 || weekdayOfYyyymmdd(date) !== wd) continue;
          const diff = daysDiffYyyymmdd(date, yyyymmdd);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestDate = date;
          }
        }
        if (bestDate) {
          const picked = byDate.get(bestDate);
          if (picked && picked.size > 0) return new Set(picked);
        }
      }
      let bestDate: string | null = null;
      let bestDiff = Infinity;
      for (const [date, svcs] of byDate) {
        if (svcs.size === 0) continue;
        const diff = daysDiffYyyymmdd(date, yyyymmdd);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestDate = date;
        }
      }
      if (bestDate) {
        const picked = byDate.get(bestDate);
        if (picked && picked.size > 0) return new Set(picked);
      }
    }
  }

  return null;
}

/**
 * Returns expired calendar.txt service IDs matching the requested weekday
 * (strictly `endDate < yyyymmdd`) from the latest expired range band.
 * Used as a stop-level fallback when part of a mixed feed (e.g. urban GTT
 * services ending Jan 29) expires earlier than another part (e.g. extraurban
 * services ending Dec 31), WITHOUT overriding explicit holiday suspensions
 * inside an active service range.
 */
export function getExpiredSubscheduleServiceIds(
  index: CompactGtfsIndex,
  yyyymmdd: string,
  weekdayIdx: number,
): Set<string> | null {
  const order = getFallbackWeekdayOrder(yyyymmdd, weekdayIdx);

  if (index.calendar && index.calendar.size > 0) {
    for (const wd of order) {
      const matches: Array<{ sid: string; endMs: number }> = [];
      let maxEndMs = -Infinity;
      for (const [sid, c] of index.calendar) {
        if (c.endDate >= yyyymmdd || !c.days[wd]) continue;
        const endMs = yyyymmddToUtcMs(c.endDate);
        matches.push({ sid, endMs });
        if (endMs > maxEndMs) maxEndMs = endMs;
      }
      if (matches.length > 0) {
        const bandFloorMs = maxEndMs - 14 * 86_400_000;
        const out = new Set<string>();
        for (const m of matches) {
          if (m.endMs >= bandFloorMs) out.add(m.sid);
        }
        if (out.size > 0) return out;
      }
    }
    return null;
  }

  if (index.calendarDates && index.calendarDates.size > 0) {
    const byDate = new Map<string, Set<string>>();
    for (const [sid, list] of index.calendarDates) {
      let maxDate = '';
      for (const item of list) {
        if (item.exceptionType === 1 && item.date > maxDate) {
          maxDate = item.date;
        }
      }
      // Strictly expired only: never override active/holiday-suspended services
      if (!maxDate || maxDate >= yyyymmdd) continue;
      for (const item of list) {
        if (item.exceptionType !== 1) continue;
        let s = byDate.get(item.date);
        if (!s) {
          s = new Set<string>();
          byDate.set(item.date, s);
        }
        s.add(sid);
      }
    }
    if (byDate.size > 0) {
      for (const wd of order) {
        let bestDate: string | null = null;
        let bestDiff = Infinity;
        for (const [date, svcs] of byDate) {
          if (svcs.size === 0 || weekdayOfYyyymmdd(date) !== wd) continue;
          const diff = daysDiffYyyymmdd(date, yyyymmdd);
          if (diff < bestDiff) {
            bestDiff = diff;
            bestDate = date;
          }
        }
        if (bestDate) {
          const picked = byDate.get(bestDate);
          if (picked && picked.size > 0) return new Set(picked);
        }
      }
    }
  }
  return null;
}

/**
 * Finds the fastest indoor pathway between two GTFS stop/node/entrance IDs using Dijkstra.
 * Returns null if the feed contains no pathways graph or the two nodes are disconnected.
 */
export function computeGtfsPathwayTime(
  index: CompactGtfsIndex | undefined,
  fromStopId: string,
  toStopId: string,
): PathwayRouteResult | null {
  if (!index?.pathways || index.pathways.size === 0) return null;
  if (!fromStopId || !toStopId || fromStopId === toStopId) return null;

  const dist = new Map<string, number>([[fromStopId, 0]]);
  const distM = new Map<string, number>([[fromStopId, 0]]);
  const prevEdge = new Map<string, { from: string; mode: number }>();
  const visited = new Set<string>();
  const queue: Array<{ id: string; cost: number }> = [{ id: fromStopId, cost: 0 }];

  while (queue.length > 0 && visited.size < 400) {
    let minIdx = 0;
    for (let i = 1; i < queue.length; i++) {
      if (queue[i].cost < queue[minIdx].cost) minIdx = i;
    }
    const cur = queue.splice(minIdx, 1)[0];
    if (visited.has(cur.id)) continue;
    visited.add(cur.id);

    if (cur.id === toStopId) {
      const modes: number[] = [];
      let trace = toStopId;
      while (trace !== fromStopId) {
        const pe = prevEdge.get(trace);
        if (!pe) break;
        modes.push(pe.mode);
        trace = pe.from;
      }
      modes.reverse();
      return {
        durationSec: Math.round(cur.cost),
        distanceMeters: Math.round(distM.get(toStopId) ?? 0),
        modes,
        fromNodeId: fromStopId,
        toNodeId: toStopId,
        source: 'gtfs_pathways',
      };
    }

    const edges = index.pathways.get(cur.id);
    if (!edges) continue;
    for (const edge of edges) {
      if (visited.has(edge.toStopId)) continue;
      const nextCost = cur.cost + edge.traversalTimeSec;
      if (nextCost < (dist.get(edge.toStopId) ?? Infinity)) {
        dist.set(edge.toStopId, nextCost);
        distM.set(edge.toStopId, (distM.get(cur.id) ?? 0) + (edge.lengthM ?? 0));
        prevEdge.set(edge.toStopId, { from: cur.id, mode: edge.mode });
        queue.push({ id: edge.toStopId, cost: nextCost });
      }
    }
  }
  return null;
}

/**
 * Estimates indoor platform entry/exit time using GTFS Pathways between a platform stop
 * and the station entrance (location_type=2) nearest to the outdoor origin/destination.
 */
export function computeStationAccessPathway(
  index: CompactGtfsIndex | undefined,
  platformStopId: string,
  externalLat: number,
  externalLon: number,
  direction: 'entry' | 'exit',
): PathwayRouteResult | null {
  if (!index?.pathways || !index.stationEntrances) return null;
  const plat = index.stops.get(platformStopId);
  if (!plat) return null;
  const stationKey = plat.parentStation || platformStopId;
  const entrances = index.stationEntrances.get(stationKey);
  if (!entrances || entrances.length === 0) return null;

  // Pick the entrance closest in ground coordinates to the approaching/departing street point
  const cosLat = Math.cos((externalLat * Math.PI) / 180);
  const ranked = [...entrances]
    .map((eid) => {
      const em = index.stops.get(eid);
      if (!em) return { eid, d2: Infinity };
      const dy = (em.lat - externalLat) * 111_320;
      const dx = (em.lon - externalLon) * 111_320 * cosLat;
      return { eid, d2: dx * dx + dy * dy };
    })
    .sort((a, b) => a.d2 - b.d2);

  for (let i = 0; i < Math.min(3, ranked.length); i++) {
    const eid = ranked[i].eid;
    const res =
      direction === 'entry'
        ? computeGtfsPathwayTime(index, eid, platformStopId)
        : computeGtfsPathwayTime(index, platformStopId, eid);
    if (res) return res;
  }
  return null;
}
