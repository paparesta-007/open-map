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
}

export interface GtfsTripMeta {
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
  createdAt: number;
}

export function parseCsvLine(line: string): string[] {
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
    stops.set(id, {
      name: getCol(h, row, 'stop_name') || id,
      code,
      desc,
      lat,
      lon,
      locationType,
      parentStation,
      platformCode,
    });
  });

  forEachCsvRow(files.get('trips.txt'), (h, row) => {
    const tripId = getCol(h, row, 'trip_id');
    const routeId = getCol(h, row, 'route_id');
    if (!tripId || !routeId) return;

    const meta: GtfsTripMeta = {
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
    createdAt: Date.now(),
  };
}

function getTzParts(timeZone: string, epochMs: number) {
  try {
    const fmt = new Intl.DateTimeFormat('en-GB', {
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
    const parts = Object.fromEntries(fmt.formatToParts(new Date(epochMs)).map((p) => [p.type, p.value]));
    const wdMap: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };
    const hour = Number(parts.hour === '24' ? 0 : parts.hour);
    const minute = Number(parts.minute);
    const second = Number(parts.second);
    return {
      yyyymmdd: `${parts.year}${parts.month}${parts.day}`,
      weekdayIdx: wdMap[parts.weekday] ?? 0,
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
  weekdayIdx: number; // 0=Mon..6=Sun
  yesterdayWeekdayIdx: number;
  midnightEpochMs: number;
  yesterdayMidnightEpochMs: number;
}

export function getZonedDayInfo(timeZone: string | undefined, nowMs: number = Date.now()): ZonedDayInfo {
  const tz = timeZone || 'Europe/Rome';
  const cur = getTzParts(tz, nowMs);
  const midnightEpochMs = nowMs - cur.secOfDay * 1000;
  // Probe midday of previous day to handle DST 23h/25h days safely
  const yestProbe = getTzParts(tz, midnightEpochMs - 12 * 3600_000);
  const yesterdayMidnightEpochMs = midnightEpochMs - 12 * 3600_000 - yestProbe.secOfDay * 1000;
  return {
    today: cur.yyyymmdd,
    yesterday: yestProbe.yyyymmdd,
    weekdayIdx: cur.weekdayIdx,
    yesterdayWeekdayIdx: yestProbe.weekdayIdx,
    midnightEpochMs,
    yesterdayMidnightEpochMs,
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
