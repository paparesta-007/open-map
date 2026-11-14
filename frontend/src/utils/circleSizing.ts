import type { VehicleType } from '../types';

export const CIRCLE_UNIFORM_ALTITUDE_M = 2_800;
export const CIRCLE_WIDE_ALTITUDE_M = 14_000;

export function getCirclePriority(
  type: VehicleType,
  isSelected: boolean,
  isHovered: boolean,
): number {
  if (isSelected) return 100;
  if (isHovered) return 50;
  switch (type) {
    case 'train':
      return 30;
    case 'metro':
      return 20;
    case 'tram':
      return 10;
    case 'bus':
      return 0;
    default:
      return 5;
  }
}

export function getCircleHierarchyScore(
  type: VehicleType,
  hash: number,
  isSelected: boolean,
  isHovered: boolean,
): number {
  const selScore = isSelected ? 10_000 : isHovered ? 5_000 : 0;
  const typeScore =
    type === 'train'
      ? 400
      : type === 'metro'
        ? 300
        : type === 'tram'
          ? 200
          : type === 'bus'
            ? 100
            : 0;
  return selScore + typeScore + hash;
}

function getWideModalScale(type: VehicleType): number {
  switch (type) {
    case 'train':
      return 1.28;
    case 'metro':
      return 1.12;
    case 'tram':
      return 0.9;
    case 'bus':
      return 0.68;
    default:
      return 0.88;
  }
}

/**
 * Computes a zoom- and density-aware scale multiplier for circular vehicle badges.
 * - At medium/wide zoom (> 2.8 km), enforces global modal hierarchy: train > metro > tram > bus,
 *   plus extra crowding compression inside dense grid cells so stacked depots don't overlap.
 * - When zoomed close in (<= 2.8 km), all vehicles smoothly converge to uniform size (1.0).
 */
export function computeDynamicCircleScale(params: {
  altitudeM: number;
  cellCount: number;
  cellRank: number;
  vehicleType: VehicleType;
  isSelected: boolean;
  isHovered: boolean;
}): number {
  const { altitudeM, cellCount, cellRank, vehicleType, isSelected, isHovered } = params;
  if (isSelected || isHovered || altitudeM <= CIRCLE_UNIFORM_ALTITUDE_M) {
    return 1.0;
  }

  const wideWeight = Math.min(
    1,
    Math.max(
      0,
      (altitudeM - CIRCLE_UNIFORM_ALTITUDE_M) /
        (CIRCLE_WIDE_ALTITUDE_M - CIRCLE_UNIFORM_ALTITUDE_M),
    ),
  );
  if (wideWeight <= 0) return 1.0;

  const targetModalScale = getWideModalScale(vehicleType);
  let scale = 1 + (targetModalScale - 1) * wideWeight;

  if (cellCount > 1) {
    if (cellRank === 0 && (vehicleType === 'train' || vehicleType === 'metro')) {
      scale *= 1 + 0.05 * wideWeight;
    } else if (cellRank >= 1) {
      const tier = Math.min(3, cellRank);
      const crowdCompress = 0.08 + tier * 0.06; // 0.14, 0.20, 0.26 additional shrink
      scale *= 1 - wideWeight * crowdCompress;
    }
  }

  return Math.max(0.48, Math.min(1.36, scale));
}
