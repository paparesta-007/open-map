import { describe, expect, it } from 'vitest';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import type { VehicleRecord } from '../types.js';

function makeVehicle(overrides: Partial<VehicleRecord> & { id: string }): VehicleRecord {
  return {
    type: 'aircraft',
    callsign: overrides.id.toUpperCase(),
    lat: 45.07,
    lon: 7.68,
    altitude: 1000,
    speed: 50,
    heading: 90,
    updatedAt: Date.now(),
    ...overrides,
  };
}

describe('InMemorySpatialStore', () => {
  it('inserts, updates cell index on cross-cell movement, and deletes cleanly with zero leaks', () => {
    const store = new InMemorySpatialStore(60_000);

    store.upsert(makeVehicle({ id: 'air:1', lat: 45.07, lon: 7.68 }));
    expect(store.getStats().aircraft).toBe(1);

    // Move vehicle from Torino cell to Tokyo cell
    store.upsert(makeVehicle({ id: 'air:1', lat: 35.68, lon: 139.76 }));

    const inTorino = store.queryBBox({ minLat: 44, maxLat: 46, minLon: 6, maxLon: 9 });
    const inTokyo = store.queryBBox({ minLat: 34, maxLat: 37, minLon: 138, maxLon: 141 });
    expect(inTorino).toHaveLength(0);
    expect(inTokyo).toHaveLength(1);

    store.delete('air:1');
    const counts = store.getInternalCounts();
    expect(counts.vehicles).toBe(0);
    expect(counts.cellKeys).toBe(0);
    expect(counts.trails).toBe(0);
  });

  it('caps breadcrumb trails at 24 points and purges expired trails completely', () => {
    const store = new InMemorySpatialStore(1_000);
    const baseNow = Date.now();

    // Move north in ~111m steps (0.001 deg) 40 times
    for (let i = 0; i < 40; i++) {
      store.upsert(
        makeVehicle({
          id: 'tram:4',
          type: 'tram',
          lat: 45.0 + i * 0.001,
          lon: 7.68,
          updatedAt: baseNow,
        }),
      );
    }

    const trail = store.getTrail('tram:4');
    expect(trail.length).toBeLessThanOrEqual(24);
    expect(trail[trail.length - 1][0]).toBeCloseTo(45.039, 4);

    // Purge after TTL expiration -> zero leftover entries in internal maps
    const removed = store.purgeExpired(baseNow + 2_500);
    expect(removed).toBe(1);
    expect(store.getInternalCounts()).toEqual({ vehicles: 0, cellKeys: 0, trails: 0 });
  });

  it('supports anti-meridian bounding box queries across 180° longitude', () => {
    const store = new InMemorySpatialStore(60_000);
    store.upsert(makeVehicle({ id: 'air:east', lat: 20, lon: 178 }));
    store.upsert(makeVehicle({ id: 'air:west', lat: 20, lon: -178 }));
    store.upsert(makeVehicle({ id: 'air:rome', lat: 41.9, lon: 12.5 }));

    const pacific = store.queryBBox({
      minLat: 10,
      maxLat: 30,
      minLon: 170,
      maxLon: -170,
    });
    expect(pacific.map((v) => v.id).sort()).toEqual(['air:east', 'air:west']);
  });

  it('preserves aircraft visibility via stratified quotas when thousands of buses are present', () => {
    const store = new InMemorySpatialStore(60_000);

    for (let i = 0; i < 50; i++) {
      store.upsert(makeVehicle({ id: `air:${i}`, type: 'aircraft', lat: 45.0, lon: 7.6 }));
    }
    for (let i = 0; i < 500; i++) {
      store.upsert(makeVehicle({ id: `bus:${i}`, type: 'bus', lat: 45.0, lon: 7.6 }));
    }

    const sampled = store.queryBBox(
      { minLat: 44, maxLat: 46, minLon: 7, maxLon: 9 },
      undefined,
      150,
    );

    expect(sampled).toHaveLength(150);
    const airCount = sampled.filter((v) => v.type === 'aircraft').length;
    // All 50 aircraft fit within the 36% aircraft share (54 slots), so 0 aircraft are dropped!
    expect(airCount).toBe(50);
  });
});
