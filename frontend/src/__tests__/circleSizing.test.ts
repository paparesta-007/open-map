import { describe, expect, it } from 'vitest';
import {
  computeDynamicCircleScale,
  getCircleHierarchyScore,
  getCirclePriority,
} from '../utils/circleSizing';

describe('Dynamic vehicle circle sizing', () => {
  it('converges all vehicles to uniform size 1.0 when zoomed close in', () => {
    for (const vehicleType of ['train', 'metro', 'tram', 'bus'] as const) {
      expect(
        computeDynamicCircleScale({
          altitudeM: 2_500,
          cellCount: 6,
          cellRank: 3,
          vehicleType,
          isSelected: false,
          isHovered: false,
        }),
      ).toBe(1.0);
    }
  });

  it('enforces global modal hierarchy train > metro > tram > bus at medium/wide zoom even for isolated vehicles', () => {
    const train = computeDynamicCircleScale({
      altitudeM: 14_500,
      cellCount: 1,
      cellRank: 0,
      vehicleType: 'train',
      isSelected: false,
      isHovered: false,
    });
    const metro = computeDynamicCircleScale({
      altitudeM: 14_500,
      cellCount: 1,
      cellRank: 0,
      vehicleType: 'metro',
      isSelected: false,
      isHovered: false,
    });
    const tram = computeDynamicCircleScale({
      altitudeM: 14_500,
      cellCount: 1,
      cellRank: 0,
      vehicleType: 'tram',
      isSelected: false,
      isHovered: false,
    });
    const bus = computeDynamicCircleScale({
      altitudeM: 14_500,
      cellCount: 1,
      cellRank: 0,
      vehicleType: 'bus',
      isSelected: false,
      isHovered: false,
    });

    expect(train).toBeGreaterThan(metro);
    expect(metro).toBeGreaterThan(tram);
    expect(tram).toBeGreaterThan(bus);
    expect(bus).toBeLessThan(0.75);
  });

  it('compresses crowded secondary circles cleanly while keeping leader priority train > metro > tram > bus', () => {
    const leaderTram = computeDynamicCircleScale({
      altitudeM: 16_000,
      cellCount: 5,
      cellRank: 0,
      vehicleType: 'tram',
      isSelected: false,
      isHovered: false,
    });
    const secondaryBus = computeDynamicCircleScale({
      altitudeM: 16_000,
      cellCount: 5,
      cellRank: 1,
      vehicleType: 'bus',
      isSelected: false,
      isHovered: false,
    });
    const tertiaryBus = computeDynamicCircleScale({
      altitudeM: 16_000,
      cellCount: 5,
      cellRank: 3,
      vehicleType: 'bus',
      isSelected: false,
      isHovered: false,
    });

    expect(leaderTram).toBeGreaterThan(secondaryBus);
    expect(tertiaryBus).toBeLessThan(secondaryBus);
    expect(tertiaryBus).toBeGreaterThanOrEqual(0.48);

    expect(getCirclePriority('train', false, false)).toBeGreaterThan(
      getCirclePriority('metro', false, false),
    );
    expect(getCirclePriority('metro', false, false)).toBeGreaterThan(
      getCirclePriority('tram', false, false),
    );
    expect(getCirclePriority('tram', false, false)).toBeGreaterThan(
      getCirclePriority('bus', false, false),
    );

    expect(getCircleHierarchyScore('train', 0.1, false, false)).toBeGreaterThan(
      getCircleHierarchyScore('metro', 0.99, false, false),
    );
    expect(getCircleHierarchyScore('metro', 0.1, false, false)).toBeGreaterThan(
      getCircleHierarchyScore('tram', 0.99, false, false),
    );
    expect(getCircleHierarchyScore('tram', 0.1, false, false)).toBeGreaterThan(
      getCircleHierarchyScore('bus', 0.99, false, false),
    );
  });
});
