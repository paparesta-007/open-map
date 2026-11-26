import type { BoundingBox, ParkingRecord } from '../types';

export function computeParkingLimitForAltitude(altitude: number): number {
  if (!Number.isFinite(altitude) || altitude <= 2_000) return Number.POSITIVE_INFINITY;
  if (altitude <= 4_000) return 60;
  if (altitude <= 7_500) return 24;
  return 10;
}

function isInsideBounds(lat: number, lon: number, b: BoundingBox): boolean {
  return lat >= b.minLat && lat <= b.maxLat && lon >= b.minLon && lon <= b.maxLon;
}

/**
 * Rates parking importance so top spots (real-time free spots known, open, higher capacity)
 * are prioritized in sparse zoomed-out views.
 */
function getParkingScore(p: ParkingRecord): number {
  let score = 0;
  if (p.freeSpots !== null) {
    score += 100; // Prioritize live occupancy data
    if (p.freeSpots > 0) score += 20;
  }
  if (p.availability === 'ok' || p.availability === 'low') {
    score += 40;
  }
  if (typeof p.totalSpots === 'number' && p.totalSpots > 0) {
    score += Math.min(30, Math.round(p.totalSpots / 20));
  }
  return score;
}

/**
 * Selects a spatially balanced subset of parkings for the active camera altitude
 * so zoomed-out city views remain clean (~10 distributed pins) while zoomed-in views
 * reveal progressively more parkings up to all parkings in range.
 */
export function selectParkingsForAltitude(
  parkings: ParkingRecord[],
  altitude: number,
  viewBounds?: BoundingBox | null,
  selectedParkingId?: string | null,
): ParkingRecord[] {
  const limit = computeParkingLimitForAltitude(altitude);
  if (!Number.isFinite(limit) || parkings.length <= limit) {
    return parkings;
  }

  const selectedParking = selectedParkingId
    ? parkings.find((p) => p.id === selectedParkingId) ?? null
    : null;

  let pool = parkings;
  let spreadBounds: BoundingBox | null = viewBounds ?? null;

  if (viewBounds) {
    const inView = parkings.filter((p) => isInsideBounds(p.lat, p.lon, viewBounds));
    if (inView.length > 0) {
      pool = inView;
    }
  }

  if (!spreadBounds || spreadBounds.maxLat <= spreadBounds.minLat || spreadBounds.maxLon <= spreadBounds.minLon) {
    let minLat = Number.POSITIVE_INFINITY;
    let maxLat = Number.NEGATIVE_INFINITY;
    let minLon = Number.POSITIVE_INFINITY;
    let maxLon = Number.NEGATIVE_INFINITY;
    for (const p of pool) {
      if (p.lat < minLat) minLat = p.lat;
      if (p.lat > maxLat) maxLat = p.lat;
      if (p.lon < minLon) minLon = p.lon;
      if (p.lon > maxLon) maxLon = p.lon;
    }
    spreadBounds = { minLat, maxLat, minLon, maxLon };
  }

  if (pool.length <= limit) {
    if (selectedParking && !pool.some((p) => p.id === selectedParking.id)) {
      return [selectedParking, ...pool];
    }
    return pool;
  }

  const latSpan = Math.max(1e-5, spreadBounds.maxLat - spreadBounds.minLat);
  const lonSpan = Math.max(1e-5, spreadBounds.maxLon - spreadBounds.minLon);
  const cols = Math.max(2, Math.min(8, Math.ceil(Math.sqrt(limit * 1.4))));
  const rows = Math.max(2, Math.min(8, Math.ceil((limit * 1.2) / cols)));

  const cells = new Map<string, ParkingRecord[]>();
  for (const p of pool) {
    if (selectedParking && p.id === selectedParking.id) continue;
    const row = Math.min(rows - 1, Math.max(0, Math.floor(((p.lat - spreadBounds.minLat) / latSpan) * rows)));
    const col = Math.min(cols - 1, Math.max(0, Math.floor(((p.lon - spreadBounds.minLon) / lonSpan) * cols)));
    const key = `${row}:${col}`;
    let bucket = cells.get(key);
    if (!bucket) {
      bucket = [];
      cells.set(key, bucket);
    }
    bucket.push(p);
  }

  const centerLat = (spreadBounds.minLat + spreadBounds.maxLat) / 2;
  const centerLon = (spreadBounds.minLon + spreadBounds.maxLon) / 2;

  const compareParkings = (a: ParkingRecord, b: ParkingRecord): number => {
    const sa = getParkingScore(a);
    const sb = getParkingScore(b);
    if (sa !== sb) return sb - sa; // Higher score first
    const da = (a.lat - centerLat) ** 2 + (a.lon - centerLon) ** 2;
    const db = (b.lat - centerLat) ** 2 + (b.lon - centerLon) ** 2;
    if (da !== db) return da - db;
    return a.id.localeCompare(b.id);
  };

  for (const bucket of cells.values()) {
    bucket.sort(compareParkings);
  }

  const result: ParkingRecord[] = [];
  if (selectedParking) {
    result.push(selectedParking);
  }

  let round = 0;
  while (result.length < limit) {
    const roundCandidates: ParkingRecord[] = [];
    for (const bucket of cells.values()) {
      if (round < bucket.length) {
        roundCandidates.push(bucket[round]);
      }
    }
    if (roundCandidates.length === 0) break;
    roundCandidates.sort(compareParkings);
    for (const candidate of roundCandidates) {
      if (result.length >= limit) break;
      result.push(candidate);
    }
    round++;
  }

  return result;
}
