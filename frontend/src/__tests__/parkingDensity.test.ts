import { describe, expect, it } from 'vitest';
import type { BoundingBox, ParkingRecord } from '../types';
import {
  computeParkingLimitForAltitude,
  selectParkingsForAltitude,
} from '../utils/parkingDensity';

function makeParking(id: string, lat: number, lon: number, freeSpots: number | null = 50): ParkingRecord {
  return {
    id,
    source: 'torino-5t',
    name: `Parking ${id}`,
    city: 'Torino',
    lat,
    lon,
    freeSpots,
    occupiedSpots: 20,
    totalSpots: 100,
    occupancyPct: 20,
    availability: freeSpots && freeSpots > 10 ? 'ok' : 'low',
  };
}

describe('parkingDensity zoom-based selection', () => {
  it('scales parking limit with camera altitude', () => {
    expect(computeParkingLimitForAltitude(15_000)).toBe(8);
    expect(computeParkingLimitForAltitude(9_000)).toBe(18);
    expect(computeParkingLimitForAltitude(5_000)).toBe(36);
    expect(computeParkingLimitForAltitude(2_000)).toBe(Number.POSITIVE_INFINITY);
  });

  it('caps zoomed-out city view at 8 spatially distributed parkings while keeping selected', () => {
    const view: BoundingBox = {
      minLat: 45.02,
      maxLat: 45.10,
      minLon: 7.62,
      maxLon: 7.72,
    };

    const parkings: ParkingRecord[] = [];
    for (let r = 0; r < 5; r++) {
      for (let c = 0; c < 5; c++) {
        parkings.push(
          makeParking(
            `p-${r}-${c}`,
            45.025 + r * 0.015,
            7.625 + c * 0.018,
            r === 0 ? null : (r + c) * 10,
          ),
        );
      }
    }

    const selectedOutlier = parkings[parkings.length - 1];
    const zoomedOut = selectParkingsForAltitude(
      parkings,
      14_000,
      view,
      selectedOutlier.id,
    );
    expect(zoomedOut).toHaveLength(8);
    expect(zoomedOut.some((p) => p.id === selectedOutlier.id)).toBe(true);

    // Medium zoom increases to 18
    const medium = selectParkingsForAltitude(parkings, 9_000, view);
    expect(medium).toHaveLength(18);

    // Close zoom shows all 25 parkings
    const closeUp = selectParkingsForAltitude(parkings, 2_000, view);
    expect(closeUp).toHaveLength(25);
  });
});
