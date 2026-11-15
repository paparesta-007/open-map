import type { BoundingBox, FuelStationRecord } from '../types';

export function computeFuelLimitForAltitude(altitude: number): number {
  if (!Number.isFinite(altitude) || altitude <= 2_000) return Number.POSITIVE_INFINITY;
  if (altitude <= 4_000) return 60;
  if (altitude <= 7_500) return 24;
  return 10;
}

function getStationBestPrice(station: FuelStationRecord): number {
  let best = Number.POSITIVE_INFINITY;
  for (let i = 0; i < station.prices.length; i++) {
    const p = station.prices[i];
    if (Number.isFinite(p.price) && p.price > 0 && p.price < best) {
      best = p.price;
    }
  }
  return best;
}

function isInsideBounds(lat: number, lon: number, b: BoundingBox): boolean {
  return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
}

/**
 * Selects a spatially balanced subset of fuel stations for the active camera altitude
 * so zoomed-out city views remain clean (~10 distributed pins) while zoomed-in views
 * reveal progressively more stations up to all stations in range.
 */
export function selectFuelStationsForAltitude(
  stations: FuelStationRecord[],
  altitude: number,
  viewBounds?: BoundingBox | null,
  selectedStationId?: string | null,
): FuelStationRecord[] {
  const limit = computeFuelLimitForAltitude(altitude);
  if (!Number.isFinite(limit) || stations.length <= limit) {
    return stations;
  }

  const selectedStation = selectedStationId
    ? stations.find((s) => s.id === selectedStationId) ?? null
    : null;

  let pool = stations;
  let spreadBounds: BoundingBox | null = viewBounds ?? null;

  if (viewBounds) {
    const inView = stations.filter((s) => isInsideBounds(s.lat, s.lon, viewBounds));
    if (inView.length > 0) {
      pool = inView;
    }
  }

  if (!spreadBounds || spreadBounds.maxLat <= spreadBounds.minLat || spreadBounds.maxLon <= spreadBounds.minLon) {
    let minLat = Number.POSITIVE_INFINITY;
    let maxLat = Number.NEGATIVE_INFINITY;
    let minLon = Number.POSITIVE_INFINITY;
    let maxLon = Number.NEGATIVE_INFINITY;
    for (const s of pool) {
      if (s.lat < minLat) minLat = s.lat;
      if (s.lat > maxLat) maxLat = s.lat;
      if (s.lon < minLon) minLon = s.lon;
      if (s.lon > maxLon) maxLon = s.lon;
    }
    spreadBounds = { minLat, maxLat, minLon, maxLon };
  }

  if (pool.length <= limit) {
    if (selectedStation && !pool.some((s) => s.id === selectedStation.id)) {
      return [selectedStation, ...pool];
    }
    return pool;
  }

  const latSpan = Math.max(1e-5, spreadBounds.maxLat - spreadBounds.minLat);
  const lonSpan = Math.max(1e-5, spreadBounds.maxLon - spreadBounds.minLon);
  const cols = Math.max(2, Math.min(8, Math.ceil(Math.sqrt(limit * 1.4))));
  const rows = Math.max(2, Math.min(8, Math.ceil((limit * 1.2) / cols)));

  const cells = new Map<string, FuelStationRecord[]>();
  for (const s of pool) {
    if (selectedStation && s.id === selectedStation.id) continue;
    const row = Math.min(rows - 1, Math.max(0, Math.floor(((s.lat - spreadBounds.minLat) / latSpan) * rows)));
    const col = Math.min(cols - 1, Math.max(0, Math.floor(((s.lon - spreadBounds.minLon) / lonSpan) * cols)));
    const key = `${row}:${col}`;
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = [];
      cells.set(key, bucket);
    }
    bucket.push(s);
  }

  const centerLat = (spreadBounds.minLat + spreadBounds.maxLat) / 2;
  const centerLon = (spreadBounds.minLon + spreadBounds.maxLon) / 2;

  const compareStations = (a: FuelStationRecord, b: FuelStationRecord): number => {
    const pa = getStationBestPrice(a);
    const pb = getStationBestPrice(b);
    if (pa !== pb) return pa - pb;
    const da = (a.lat - centerLat) ** 2 + (a.lon - centerLon) ** 2;
    const db = (b.lat - centerLat) ** 2 + (b.lon - centerLon) ** 2;
    if (da !== db) return da - db;
    return a.id.localeCompare(b.id);
  };

  for (const bucket of cells.values()) {
    bucket.sort(compareStations);
  }

  const result: FuelStationRecord[] = [];
  if (selectedStation) {
    result.push(selectedStation);
  }

  let round = 0;
  while (result.length < limit) {
    const roundCandidates: FuelStationRecord[] = [];
    for (const bucket of cells.values()) {
      if (round < bucket.length) {
        roundCandidates.push(bucket[round]);
      }
    }
    if (roundCandidates.length === 0) break;
    roundCandidates.sort(compareStations);
    for (const candidate of roundCandidates) {
      if (result.length >= limit) break;
      result.push(candidate);
    }
    round++;
  }

  return result;
}
