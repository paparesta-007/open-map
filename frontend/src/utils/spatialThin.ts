export interface SpatialPointItem {
  id: string;
  lat: number;
  lon: number;
}

export interface SpatialThinOptions {
  selectedId?: string | null;
  maxItems?: number;
  cellSizeDeg?: number;
}

/**
 * Compute an adaptive spatial grid size in degrees from camera altitude (meters).
 * Wider camera altitudes merge nearby markers into 1 representative per screen bucket,
 * eliminating MapLibre symbol collision & GeoJSON worker thrashing.
 */
export function gridSizeDegForAltitude(altitudeM: number): number {
  if (altitudeM > 120_000) return 0.14;
  if (altitudeM > 45_000) return 0.045;
  if (altitudeM > 15_000) return 0.014;
  if (altitudeM > 4_500) return 0.0045;
  if (altitudeM > 1_800) return 0.0018;
  return 0.0006;
}

/**
 * O(N) spatial thinning keeping at most 1 item per geographic grid bucket,
 * always preserving `selectedId` and capping total emitted features to `maxItems`.
 */
export function spatialThinByAltitude<T extends SpatialPointItem>(
  items: T[],
  altitudeM: number,
  options?: SpatialThinOptions,
): T[] {
  if (items.length === 0) return [];
  const maxItems = options?.maxItems ?? 110;
  const selectedId = options?.selectedId ?? null;
  const cellDeg = options?.cellSizeDeg ?? gridSizeDegForAltitude(altitudeM);

  const selected = selectedId ? items.find((it) => it.id === selectedId) : undefined;
  const occupied = new Set<string>();
  const out: T[] = [];

  if (selected) {
    out.push(selected);
    const sKey = `${Math.floor(selected.lat / cellDeg)}:${Math.floor(selected.lon / cellDeg)}`;
    occupied.add(sKey);
  }

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (selected && item.id === selected.id) continue;
    if (!Number.isFinite(item.lat) || !Number.isFinite(item.lon)) continue;

    const bucketKey = `${Math.floor(item.lat / cellDeg)}:${Math.floor(item.lon / cellDeg)}`;
    if (occupied.has(bucketKey)) continue;
    occupied.add(bucketKey);
    out.push(item);
    if (out.length >= maxItems) break;
  }

  return out;
}

/**
 * Fast fingerprint for a GeoJSON feature list so unchanged data skips `GeoJSONSource.setData()`.
 */
export function buildFeatureSignature<T extends { id: string }>(
  items: T[],
  extra = '',
): string {
  if (items.length === 0) return `0|${extra}`;
  const first = items[0].id;
  const mid = items[Math.floor(items.length / 2)].id;
  const last = items[items.length - 1].id;
  return `${items.length}|${first}|${mid}|${last}|${extra}`;
}
