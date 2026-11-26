import { describe, expect, it } from 'vitest';
import type { BoundingBox, ParkingRecord } from '../types';
import {
  computeParkingLimitForAltitude,
  selectParkingsForAltitude,
} from '../utils/parkingDensity';

function makeParking(
  id: string,
  lat: number,
  lon: number,
  freeSpots: number | null = null,
  totalSpots = 150,
): ParkingRecord {
  return {
    id,
    name: `Parking ${id}`,
    city: 'Torino',
    lat,
    lon,
    totalSpots,
    freeSpots,
    occupiedSpots: freeSpots !== null ? totalSpots - freeSpots : null,
    occupancyPct: freeSpots !== null ? Math.round(((totalSpots - freeSpots) / totalSpots) * 100) : null,
    source: 'torino-5t',
    availability: freeSpots !== null ? (freeSpots > 0 ? 'ok' : 'full') : 'ok',
    tariffs: 'Oraria',
    address: 'Via Roma',
  };
}

describe('parkingDensity zoom-based selection', () => {
  it('scales parking limit with camera altitude', () => {
    expect(computeParkingLimitForAltitude(12_000)).toBe(10);
    expect(computeParkingLimitForAltitude(5_500)).toBe(24);
    expect(computeParkingLimitForAltitude(3_000)).toBe(60);
    expect(computeParkingLimitForAltitude(1_500)).toBe(Number.POSITIVE_INFINITY);
  });

  it('caps zoomed-out city view at 10 spatially distributed parkings while keeping selected and prioritizing live spots', () => {
    const view: BoundingBox = {
      minLat: 45.02,
      maxLat: 45.10,
      minLon: 7.63,
      maxLon: 7.73,
    };

    const parkings: ParkingRecord[] = [];
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        // Some with live freeSpots, some without
        const hasLive = (r + c) % 2 === 0;
        parkings.push(
          makeParking(
            `p-${r}-${c}`,
            45.025 + r * 0.012,
            7.635 + c * 0.015,
            hasLive ? 45 + r * 5 : null,
            200,
          ),
        );
      }
    }

    const selectedOutlier = parkings[parkings.length - 1];
    const zoomedOut = selectParkingsForAltitude(
      parkings,
      11_000,
      view,
      selectedOutlier.id,
    );
    expect(zoomedOut).toHaveLength(10);
    expect(zoomedOut.some((p) => p.id === selectedOutlier.id)).toBe(true);

    // Ensure spatial distribution across view (not all in one quadrant)
    const lats = zoomedOut.map((p) => p.lat);
    const lons = zoomedOut.map((p) => p.lon);
    expect(Math.max(...lats) - Math.min(...lats)).toBeGreaterThan(0.03);
    expect(Math.max(...lons) - Math.min(...lons)).toBeGreaterThan(0.04);

    // Medium zoom increases to 24
    const medium = selectParkingsForAltitude(parkings, 5_500, view);
    expect(medium).toHaveLength(24);

    // Close zoom shows all 36 parkings
    const closeUp = selectParkingsForAltitude(parkings, 1_500, view);
    expect(closeUp).toHaveLength(36);
  });
});
