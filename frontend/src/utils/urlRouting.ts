import type { TripModeFilter, TripPlannerPoint, TripSortMode } from '../types';

export type AppRouteView = 'landing' | 'map' | 'station' | 'station-v2' | 'itinerary' | 'schedules';
export type TimingMode = 'now' | 'depart_at' | 'arrive_by';

export interface ParsedMapRouteParams {
  from?: TripPlannerPoint;
  to?: TripPlannerPoint;
  timingMode?: TimingMode;
  targetDate?: string;
  targetTime?: string;
  targetMs?: number;
  modeFilter?: TripModeFilter;
  sortBy?: TripSortMode;
  center?: { lat: number; lon: number; zoom?: number };
  openPlanner?: boolean;
  stop?: {
    stopId: string;
    stopName: string;
    feedId?: string;
    lat: number;
    lon: number;
  };
  vehicleId?: string;
  vehicleLat?: number;
  vehicleLon?: number;
  airportCode?: string;
  airportLat?: number;
  airportLon?: number;
  place?: {
    lat: number;
    lon: number;
    name?: string;
    subtitle?: string;
  };
  hasLegacyOrMapQuery: boolean;
}

const VALID_MODES = new Set<TripModeFilter>(['all', 'transit', 'train', 'car', 'bike', 'walk']);
const VALID_SORTS = new Set<TripSortMode>([
  'recommended',
  'fastest',
  'safest',
  'departure',
  'fewest_transfers',
  'cheapest',
  'greenest',
]);

const MAP_QUERY_KEYS = [
  'inizio',
  'fine',
  'from',
  'to',
  'fromLat',
  'fromLon',
  'toLat',
  'toLon',
  'stop',
  'vehicle',
  'airport',
  'placeLat',
  'placeLon',
  'centro',
  'planner',
];

export function isValidCoord(lat: number, lon: number): boolean {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return false;
  if (lat === 0 && lon === 0) return false;
  return true;
}

export function parseCoordPair(raw: string | null | undefined): { lat: number; lon: number } | null {
  if (!raw) return null;
  const cleaned = raw.trim();
  const match = /^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/.exec(cleaned);
  if (!match) return null;
  const lat = Number(match[1]);
  const lon = Number(match[2]);
  if (!isValidCoord(lat, lon)) return null;
  return { lat, lon };
}

export function formatCoordPair(lat: number, lon: number, decimals = 5): string {
  return `${lat.toFixed(decimals)},${lon.toFixed(decimals)}`;
}

export function isValidLocalDateString(raw: string): boolean {
  const m = /^(20[2-3]\d)-(\d{2})-(\d{2})$/.exec(raw);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(y, mo - 1, d);
  return dt.getFullYear() === y && dt.getMonth() === mo - 1 && dt.getDate() === d;
}

export function isValidLocalTimeString(raw: string): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(raw);
  if (!m) return false;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h >= 0 && h <= 23 && min >= 0 && min <= 59;
}

export function toLocalDateInputValue(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function toLocalTimeInputValue(d: Date): string {
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function parseDateTimeParam(
  raw: string | null | undefined,
): { date: string; time: string; ms: number } | null {
  if (!raw) return null;
  const s = raw.trim();
  const dtMatch = /^(20[2-3]\d-\d{2}-\d{2})[T ](\d{2}:\d{2})$/.exec(s);
  if (dtMatch) {
    const [, date, time] = dtMatch;
    if (!isValidLocalDateString(date) || !isValidLocalTimeString(time)) return null;
    const [yy, mo, dd] = date.split('-').map(Number);
    const [hh, mm] = time.split(':').map(Number);
    const d = new Date(yy, mo - 1, dd, hh, mm, 0, 0);
    return { date, time, ms: d.getTime() };
  }

  if (/^\d{12,14}$/.test(s)) {
    const ms = Number(s);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    const y = d.getFullYear();
    if (y < 2024 || y > 2035) return null;
    return {
      date: toLocalDateInputValue(d),
      time: toLocalTimeInputValue(d),
      ms,
    };
  }
  return null;
}

export function zoomToAltitude(zoom: number | undefined): number {
  const z = typeof zoom === 'number' && Number.isFinite(zoom) ? Math.max(4, Math.min(18, zoom)) : 13;
  // Rough MapLibre pitch-0 approximation matching GlobeViewer altitudes
  return Math.round(45_000_000 / Math.pow(2, z));
}

export function parseMapSearchParams(search: string): ParsedMapRouteParams {
  const sp = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const result: ParsedMapRouteParams = { hasLegacyOrMapQuery: false };

  result.hasLegacyOrMapQuery = MAP_QUERY_KEYS.some((k) => {
    const v = sp.get(k);
    return v !== null && v.trim() !== '';
  });

  // Origin: inizio=lat,lon | from=lat,lon | fromLat + fromLon
  let fromCoord = parseCoordPair(sp.get('inizio')) ?? parseCoordPair(sp.get('from'));
  if (!fromCoord) {
    const fLat = sp.get('fromLat');
    const fLon = sp.get('fromLon');
    if (fLat !== null && fLon !== null) {
      const lat = Number(fLat);
      const lon = Number(fLon);
      if (isValidCoord(lat, lon)) fromCoord = { lat, lon };
    }
  }
  const fromName = sp.get('inizioNome')?.trim() || sp.get('fromName')?.trim() || undefined;
  if (fromCoord) {
    result.from = {
      lat: fromCoord.lat,
      lon: fromCoord.lon,
      name: fromName || `${fromCoord.lat.toFixed(4)}, ${fromCoord.lon.toFixed(4)}`,
    };
  }

  // Destination: fine=lat,lon | to=lat,lon | toLat + toLon
  let toCoord = parseCoordPair(sp.get('fine')) ?? parseCoordPair(sp.get('to'));
  if (!toCoord) {
    const tLat = sp.get('toLat');
    const tLon = sp.get('toLon');
    if (tLat !== null && tLon !== null) {
      const lat = Number(tLat);
      const lon = Number(tLon);
      if (isValidCoord(lat, lon)) toCoord = { lat, lon };
    }
  }
  const toName = sp.get('fineNome')?.trim() || sp.get('toName')?.trim() || undefined;
  if (toCoord) {
    result.to = {
      lat: toCoord.lat,
      lon: toCoord.lon,
      name: toName || `${toCoord.lat.toFixed(4)}, ${toCoord.lon.toFixed(4)}`,
    };
  }

  // Timing: arriva/arriveByMs takes precedence over parti/departureMs
  const arriveParsed = parseDateTimeParam(sp.get('arriva') ?? sp.get('arriveByMs'));
  const departParsed = parseDateTimeParam(sp.get('parti') ?? sp.get('departureMs'));
  if (arriveParsed) {
    result.timingMode = 'arrive_by';
    result.targetDate = arriveParsed.date;
    result.targetTime = arriveParsed.time;
    result.targetMs = arriveParsed.ms;
  } else if (departParsed) {
    result.timingMode = 'depart_at';
    result.targetDate = departParsed.date;
    result.targetTime = departParsed.time;
    result.targetMs = departParsed.ms;
  }

  const rawMode = (sp.get('modo') ?? sp.get('mode') ?? '').trim().toLowerCase() as TripModeFilter;
  if (VALID_MODES.has(rawMode)) result.modeFilter = rawMode;

  const rawSort = (sp.get('ordina') ?? sp.get('sort') ?? '').trim().toLowerCase() as TripSortMode;
  if (VALID_SORTS.has(rawSort)) result.sortBy = rawSort;

  if (sp.get('planner') === '1' || sp.get('planner') === 'true' || (result.from && result.to)) {
    result.openPlanner = true;
  }

  // Stop deep link
  const stopId = sp.get('stop')?.trim();
  const rawLat = sp.get('lat');
  const rawLon = sp.get('lon');
  const latNum = rawLat !== null ? Number(rawLat) : NaN;
  const lonNum = rawLon !== null ? Number(rawLon) : NaN;
  if (stopId && isValidCoord(latNum, lonNum)) {
    result.stop = {
      stopId,
      stopName: sp.get('name')?.trim() || stopId,
      feedId: sp.get('feed')?.trim() || undefined,
      lat: latNum,
      lon: lonNum,
    };
  }

  // Vehicle deep link
  const vehicleId = sp.get('vehicle')?.trim();
  if (vehicleId) {
    result.vehicleId = vehicleId;
    if (isValidCoord(latNum, lonNum)) {
      result.vehicleLat = latNum;
      result.vehicleLon = lonNum;
    }
  }

  // Airport deep link
  const airportCode = sp.get('airport')?.trim();
  if (airportCode) {
    result.airportCode = airportCode;
    if (isValidCoord(latNum, lonNum)) {
      result.airportLat = latNum;
      result.airportLon = lonNum;
    }
  }

  // Place deep link
  const pLatRaw = sp.get('placeLat');
  const pLonRaw = sp.get('placeLon');
  if (pLatRaw !== null && pLonRaw !== null) {
    const pLat = Number(pLatRaw);
    const pLon = Number(pLonRaw);
    if (isValidCoord(pLat, pLon)) {
      result.place = {
        lat: pLat,
        lon: pLon,
        name: sp.get('placeName')?.trim() || undefined,
        subtitle: sp.get('placeSub')?.trim() || undefined,
      };
    }
  }

  // Map center shortcut
  const centerCoord =
    parseCoordPair(sp.get('centro')) ??
    (!stopId && !vehicleId && !airportCode && isValidCoord(latNum, lonNum)
      ? { lat: latNum, lon: lonNum }
      : null);
  if (centerCoord) {
    const zRaw = sp.get('zoom');
    const zNum = zRaw !== null ? Number(zRaw) : undefined;
    result.center = {
      lat: centerCoord.lat,
      lon: centerCoord.lon,
      zoom: typeof zNum === 'number' && Number.isFinite(zNum) ? zNum : undefined,
    };
  }

  return result;
}

export interface BuildMapUrlOptions {
  from?: TripPlannerPoint | null;
  to?: TripPlannerPoint | null;
  timingMode?: TimingMode;
  targetDate?: string;
  targetTime?: string;
  modeFilter?: TripModeFilter;
  sortBy?: TripSortMode;
  center?: { lat: number; lon: number; zoom?: number } | null;
  openPlanner?: boolean;
}

export function buildMapUrl(opts: BuildMapUrlOptions = {}): string {
  const sp = new URLSearchParams();
  if (opts.from && opts.to) {
    sp.set('inizio', formatCoordPair(opts.from.lat, opts.from.lon));
    sp.set('fine', formatCoordPair(opts.to.lat, opts.to.lon));
    if (opts.from.name?.trim()) sp.set('inizioNome', opts.from.name.trim());
    if (opts.to.name?.trim()) sp.set('fineNome', opts.to.name.trim());
    if (
      opts.timingMode &&
      opts.timingMode !== 'now' &&
      opts.targetDate &&
      opts.targetTime &&
      isValidLocalDateString(opts.targetDate) &&
      isValidLocalTimeString(opts.targetTime)
    ) {
      sp.set(
        opts.timingMode === 'arrive_by' ? 'arriva' : 'parti',
        `${opts.targetDate}T${opts.targetTime}`,
      );
    }
    if (opts.modeFilter && opts.modeFilter !== 'all') sp.set('modo', opts.modeFilter);
    if (opts.sortBy && opts.sortBy !== 'recommended') sp.set('ordina', opts.sortBy);
  } else {
    if (opts.openPlanner) sp.set('planner', '1');
    if (opts.center && isValidCoord(opts.center.lat, opts.center.lon)) {
      sp.set('centro', formatCoordPair(opts.center.lat, opts.center.lon, 4));
      if (typeof opts.center.zoom === 'number' && Number.isFinite(opts.center.zoom)) {
        sp.set('zoom', String(Math.round(opts.center.zoom)));
      }
    }
  }
  const qs = sp.toString();
  return qs ? `/map?${qs}` : '/map';
}

export function resolveRouteView(
  pathname: string,
  search: string,
): { view: AppRouteView; shouldCanonicalizeToMap: boolean } {
  const cleanPath = (pathname || '/').replace(/\/+$/, '') || '/';
  if (cleanPath === '/orari' || cleanPath.startsWith('/orari/')) {
    return { view: 'schedules', shouldCanonicalizeToMap: false };
  }
  if (cleanPath === '/itinerario' || cleanPath.startsWith('/itinerario/')) {
    return { view: 'itinerary', shouldCanonicalizeToMap: false };
  }
  if (cleanPath === '/stazione-2' || cleanPath.startsWith('/stazione-2/')) {
    return { view: 'station-v2', shouldCanonicalizeToMap: false };
  }
  if (cleanPath === '/stazione' || cleanPath.startsWith('/stazione/')) {
    return { view: 'station', shouldCanonicalizeToMap: false };
  }
  if (cleanPath === '/map' || cleanPath.startsWith('/map/')) {
    return { view: 'map', shouldCanonicalizeToMap: false };
  }
  const parsed = parseMapSearchParams(search);
  if (parsed.hasLegacyOrMapQuery) {
    return { view: 'map', shouldCanonicalizeToMap: true };
  }
  return { view: 'landing', shouldCanonicalizeToMap: false };
}
