import type { VehicleRecord } from '../types';

export const LONG_RANGE_ICON_ALTITUDE_M = 2_400_000;
export const URBAN_ICON_ALTITUDE_M = 22_000;
export const SHIP_ICON_ALTITUDE_M = 22_000;
export const TRAIN_ICON_ALTITUDE_M = 1_600_000;
export const SURFACE_2D_VEHICLE_ALTITUDE_M = 2_200;
export const LONG_RANGE_LABEL_ALTITUDE_M = 150_000;
export const URBAN_LABEL_ALTITUDE_M = 36_000;
export const LONG_RANGE_CELL_PX = 26;
/** Percentuale di mezzi urbani mantenuti visibili (0-100). 100 = nessun taglio casuale lato client. */
export const ALTITUDE_THINNING_KEEP_PERCENT = 100;

const LONG_DISTANCE_BUS_RE =
  /flixbus|europa-flixbus|itabus|marinobus|eurolines|blablabus|blablacar|regiojet|alsa|ouibus|megabus|sindbad|intercity/i;

const EXPRESS_TRAIN_RE = /^(FR|FA|FB|IC|ICN|ITALO|TGV|EUROSTAR|FRECCIA|NTV)/i;

export function isLongDistanceBusRecord(v: VehicleRecord): boolean {
  if (v.type !== 'bus') return false;
  if (v.meta?.isLongDistance) return true;
  const metaText = `${v.meta?.operator || ''} ${v.meta?.source || ''} ${v.meta?.city || ''}`;
  return LONG_DISTANCE_BUS_RE.test(metaText);
}

export interface VehicleVisibilityDecision {
  visible: boolean;
  showIcon: boolean;
  isLongDistanceBus: boolean;
  isLongRangeSurface: boolean;
  isUrban: boolean;
  isTrain: boolean;
  isShip: boolean;
  wantsLongRangeLabel: boolean;
}

export function evaluateVehicleZoomVisibility(params: {
  record: VehicleRecord;
  altitude: number;
  hasPrimaryLongRange: boolean;
  hash: number;
  isSelected: boolean;
  isHovered: boolean;
  isExplicitlyWhitelisted: boolean;
}): VehicleVisibilityDecision {
  const {
    record: rec,
    altitude,
    hasPrimaryLongRange,
    hash,
    isSelected,
    isHovered,
    isExplicitlyWhitelisted,
  } = params;

  const isLongDistanceBus = isLongDistanceBusRecord(rec);
  const isUrban =
    !isLongDistanceBus &&
    (rec.type === 'bus' || rec.type === 'tram' || rec.type === 'metro');
  const isTrain = rec.type === 'train';
  const isLongRangeSurface = isTrain || isLongDistanceBus;
  const isShip = rec.type === 'ship';

  const isUrbanIconZoom = altitude <= URBAN_ICON_ALTITUDE_M;
  const isShipIconZoom = altitude <= SHIP_ICON_ALTITUDE_M;
  const isTrainIconZoom = altitude <= TRAIN_ICON_ALTITUDE_M;
  const isLongRangeIconZoom = altitude <= LONG_RANGE_ICON_ALTITUDE_M;

  let visible = true;
  if (!isSelected && !isHovered && !isExplicitlyWhitelisted) {
    if ((isUrban || (isShip && hasPrimaryLongRange)) && altitude > TRAIN_ICON_ALTITUDE_M) {
      visible = false;
    } else if (isLongRangeSurface && !isTrainIconZoom) {
      visible = false;
    } else if (!isUrban && !isLongRangeSurface && altitude > 3_800_000 && hash > 60) {
      visible = false;
    } else if (
      ALTITUDE_THINNING_KEEP_PERCENT < 100 &&
      altitude > 850 &&
      hash >= ALTITUDE_THINNING_KEEP_PERCENT
    ) {
      visible = false;
    }
  }

  const showIcon =
    isSelected ||
    isHovered ||
    (isUrban
      ? isUrbanIconZoom
      : isShip
        ? isShipIconZoom
        : isLongRangeSurface
          ? isTrainIconZoom
          : isLongRangeIconZoom);

  const wantsLongRangeLabel =
    (rec.type === 'aircraft' || isShip || isLongDistanceBus) &&
    altitude <= LONG_RANGE_LABEL_ALTITUDE_M;

  return {
    visible,
    showIcon,
    isLongDistanceBus,
    isLongRangeSurface,
    isUrban,
    isTrain,
    isShip,
    wantsLongRangeLabel,
  };
}

export function computeLongRangeOverlapScore(params: {
  record: VehicleRecord;
  isLongDistanceBus: boolean;
  hash: number;
  isSelected: boolean;
  isHovered: boolean;
  isExplicitlyWhitelisted: boolean;
}): number {
  const {
    record: rec,
    isLongDistanceBus,
    hash,
    isSelected,
    isHovered,
    isExplicitlyWhitelisted,
  } = params;
  if (isSelected || isHovered || isExplicitlyWhitelisted) {
    return Number.POSITIVE_INFINITY;
  }
  const isPriorityExpress =
    isLongDistanceBus ||
    EXPRESS_TRAIN_RE.test(`${rec.meta?.routeId || ''} ${rec.callsign}`);
  return (isPriorityExpress ? 400 : 0) + (rec.speed > 0.5 ? 200 : 0) + hash;
}

export interface LongRangeCandidate<TFeature = unknown> {
  x: number;
  y: number;
  score: number;
  isPinned: boolean;
  feature?: TFeature;
  coneFeature?: TFeature;
}

/**
 * Declutters overlapping long-range surface icons (trains & intercity coaches)
 * using true screen-space Euclidean distance so icons within `minDistancePx`
 * never stack regardless of grid cell boundaries.
 */
export function filterOverlappingLongRangeCandidates<TFeature>(
  candidates: Array<LongRangeCandidate<TFeature>>,
  minDistancePx = LONG_RANGE_CELL_PX,
): Array<LongRangeCandidate<TFeature>> {
  if (candidates.length <= 1) return candidates;
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const cellSize = Math.max(8, minDistancePx);
  const minDistSq = cellSize * cellSize;
  const grid = new Map<string, Array<{ x: number; y: number }>>();
  const accepted: Array<LongRangeCandidate<TFeature>> = [];

  for (const c of sorted) {
    const gx = Math.floor(c.x / cellSize);
    const gy = Math.floor(c.y / cellSize);

    let overlaps = false;
    if (!c.isPinned) {
      for (let dx = -1; dx <= 1 && !overlaps; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const cell = grid.get(`${gx + dx}:${gy + dy}`);
          if (!cell) continue;
          for (const p of cell) {
            const rx = c.x - p.x;
            const ry = c.y - p.y;
            if (rx * rx + ry * ry < minDistSq) {
              overlaps = true;
              break;
            }
          }
        }
      }
    }

    if (overlaps) continue;
    accepted.push(c);
    const key = `${gx}:${gy}`;
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push({ x: c.x, y: c.y });
  }

  return accepted;
}
