import { describe, expect, it } from 'vitest';
import type { BoundingBox, FuelStationRecord } from '../types';
import {
  computeFuelLimitForAltitude,
  selectFuelStationsForAltitude,
} from '../utils/fuelDensity';

function makeStation(id: string, lat: number, lon: number, price = 1.85): FuelStationRecord {
  return {
    id,
    brand: 'Eni',
    operator: 'Eni S.p.A.',
    stationType: 'Stradale',
    name: `Station ${id}`,
    address: 'Via Roma',
    city: 'Piacenza',
    province: 'PC',
    lat,
    lon,
    prices: [{ fuel: 'Benzina', price, isSelf: true }],
  };
}

describe('fuelDensity zoom-based selection', () => {
  it('scales station limit with camera altitude', () => {
    expect(computeFuelLimitForAltitude(12_000)).toBe(10);
    expect(computeFuelLimitForAltitude(5_500)).toBe(24);
    expect(computeFuelLimitForAltitude(3_000)).toBe(60);
    expect(computeFuelLimitForAltitude(1_500)).toBe(Number.POSITIVE_INFINITY);
  });

  it('caps zoomed-out city view at 10 spatially distributed stations while keeping selected', () => {
    const view: BoundingBox = {
      minLat: 45.01,
      maxLat: 45.09,
      minLon: 9.65,
      maxLon: 9.75,
    };

    const stations: FuelStationRecord[] = [];
    for (let r = 0; r < 6; r++) {
      for (let c = 0; c < 6; c++) {
        stations.push(
          makeStation(
            `s-${r}-${c}`,
            45.015 + r * 0.013,
            9.655 + c * 0.017,
            1.79 + (r + c) * 0.01,
          ),
        );
      }
    }

    const selectedOutlier = stations[stations.length - 1];
    const zoomedOut = selectFuelStationsForAltitude(
      stations,
      11_000,
      view,
      selectedOutlier.id,
    );
    expect(zoomedOut).toHaveLength(10);
    expect(zoomedOut.some((s) => s.id === selectedOutlier.id)).toBe(true);

    // Ensure spatial distribution across quadrants (not all bunched in first corner)
    const lats = zoomedOut.map((s) => s.lat);
    const lons = zoomedOut.map((s) => s.lon);
    expect(Math.max(...lats) - Math.min(...lats)).toBeGreaterThan(0.03);
    expect(Math.max(...lons) - Math.min(...lons)).toBeGreaterThan(0.04);

    // Medium zoom increases to 24
    const medium = selectFuelStationsForAltitude(stations, 5_500, view);
    expect(medium).toHaveLength(24);

    // Close zoom shows all 36 stations
    const closeUp = selectFuelStationsForAltitude(stations, 1_500, view);
    expect(closeUp).toHaveLength(36);
  });
});
