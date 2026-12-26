import type { LineTimetableDirection, LineTimetableStop } from '../types';

export interface GroupedTimetableStop {
  key: string;
  baseKey: string;
  displayName: string;
  meta: LineTimetableStop;
  stopIds: Set<string>;
  nameKeys: Set<string>;
  rawNames: Set<string>;
}

const MAX_SIBLING_STOP_METERS = 450;

export function normStopKey(name?: string): string {
  return (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/**
 * Normalizes a stop name down to its physical station/place name by stripping
 * Italian/GTFS pole codes (e.g. "Fermata 39 - PORTA NUOVA" -> "porta nuova"),
 * "#1234" tags, and directional suffixes ("(Dir. Nord)", "(Bin. 2)").
 */
export function baseStopPlaceKey(name?: string): string {
  let cleaned = (name || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  // Leading pole prefixes like "Fermata 39 - PORTA NUOVA", "Fermata #40:", "Fermata M123 -"
  cleaned = cleaned.replace(/^\s*fermata\s+#?[a-z0-9]+\s*[-–:]\s*/i, '');
  // Trailing or standalone pole tags like "#39", "(Dir. Nord)", "(Bin. 1)", "(Direzione ...)"
  cleaned = cleaned.replace(/\((?:dir\.?|direzione|bin\.?|binario|banchina|lato|corsia)[^)]*\)/gi, ' ');
  cleaned = cleaned.replace(/#[a-z0-9]+/gi, ' ');
  return cleaned.replace(/[^a-z0-9]+/g, ' ').trim();
}

export function cleanStopDisplayName(name?: string): string {
  const raw = (name || '').trim();
  if (!raw) return '';
  const stripped = raw
    .replace(/^\s*fermata\s+#?[a-z0-9]+\s*[-–:]\s*/i, '')
    .replace(/\s+#[a-z0-9]+$/i, '')
    .trim();
  return stripped || raw;
}

function hasValidCoords(lat: number, lon: number): boolean {
  return Number.isFinite(lat) && Number.isFinite(lon) && (Math.abs(lat) > 0.001 || Math.abs(lon) > 0.001);
}

export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function samePhysicalStop(group: GroupedTimetableStop, st: LineTimetableStop, baseKey: string, nameKey: string): boolean {
  const groupCoordsValid = hasValidCoords(group.meta.lat, group.meta.lon);
  const stCoordsValid = hasValidCoords(st.lat, st.lon);
  const withinRadius =
    !groupCoordsValid ||
    !stCoordsValid ||
    haversineMeters(group.meta.lat, group.meta.lon, st.lat, st.lon) <= MAX_SIBLING_STOP_METERS;

  if (!withinRadius) return false;
  if (st.stopId && group.stopIds.has(st.stopId)) return true;
  if (nameKey && group.nameKeys.has(nameKey)) return true;
  return Boolean(baseKey && group.baseKey && baseKey === group.baseKey);
}

/**
 * Collapses outbound/inbound opposite-side stops (e.g. Fermata 39 - PORTA NUOVA
 * and Fermata 40 - PORTA NUOVA) into single bidirectional stops so a 15-stop line
 * lists ~15 stops instead of 30 while matching both directions when selected.
 */
export function groupTimetableStops(
  directions: LineTimetableDirection[],
  selectedDestFilter = 'ALL',
): GroupedTimetableStop[] {
  const groups: GroupedTimetableStop[] = [];
  const baseKeyCounts = new Map<string, number>();
  const destFilterNorm = selectedDestFilter === 'ALL' ? '' : normStopKey(selectedDestFilter);

  for (const dir of directions) {
    if (
      destFilterNorm &&
      normStopKey(dir.headsign) !== destFilterNorm &&
      !dir.trips.some((t) => normStopKey(t.headsign) === destFilterNorm)
    ) {
      continue;
    }

    for (const st of dir.stops) {
      const nameKey = normStopKey(st.stopName);
      const baseKey = baseStopPlaceKey(st.stopName) || nameKey;
      if (!nameKey && !baseKey) continue;

      const existing = groups.find((g) => samePhysicalStop(g, st, baseKey, nameKey));
      if (existing) {
        if (st.stopId) existing.stopIds.add(st.stopId);
        if (nameKey) existing.nameKeys.add(nameKey);
        if (st.stopName) existing.rawNames.add(st.stopName.trim());
        // If two opposite poles (e.g. Fermata 39 / Fermata 40) share the same station name,
        // display the clean station name rather than one direction's pole number.
        if (existing.rawNames.size > 1) {
          const clean = cleanStopDisplayName(existing.meta.stopName);
          if (clean) existing.displayName = clean;
        }
        continue;
      }

      const clean = cleanStopDisplayName(st.stopName);
      const idRoot = baseKey || nameKey;
      const occ = baseKeyCounts.get(idRoot) ?? 0;
      baseKeyCounts.set(idRoot, occ + 1);
      const key = `${idRoot}@${occ}`;
      groups.push({
        key,
        baseKey,
        displayName: clean || st.stopName,
        meta: st,
        stopIds: new Set(st.stopId ? [st.stopId] : []),
        nameKeys: new Set(nameKey ? [nameKey] : []),
        rawNames: new Set(st.stopName ? [st.stopName.trim()] : []),
      });
    }
  }

  return groups;
}

export function findMatchingStopIndices(
  stops: LineTimetableStop[],
  group: GroupedTimetableStop,
): number[] {
  const indices: number[] = [];
  for (let i = 0; i < stops.length; i++) {
    const st = stops[i];
    const nameKey = normStopKey(st.stopName);
    const baseKey = baseStopPlaceKey(st.stopName) || nameKey;
    if (samePhysicalStop(group, st, baseKey, nameKey)) {
      indices.push(i);
    }
  }
  return indices;
}

export function findNearestGroupedStop(
  groups: GroupedTimetableStop[],
  lat: number,
  lon: number,
): GroupedTimetableStop | null {
  if (!hasValidCoords(lat, lon) || groups.length === 0) return null;
  let best: GroupedTimetableStop | null = null;
  let bestDist = Infinity;
  for (const g of groups) {
    if (!hasValidCoords(g.meta.lat, g.meta.lon)) continue;
    const d = haversineMeters(lat, lon, g.meta.lat, g.meta.lon);
    if (d < bestDist) {
      bestDist = d;
      best = g;
    }
  }
  return best;
}
