import { describe, expect, it } from 'vitest';
import { InMemorySpatialStore } from '../store/spatialStore.js';

describe('Long-distance bus filtering in spatial store', () => {
  it('returns only long-distance buses when longDistanceBusOnly is enabled at wide zoom', () => {
    const store = new InMemorySpatialStore(60_000);
    const now = Date.now();

    store.upsertBatch([
      {
        id: 'gtt-bus-1',
        type: 'bus',
        callsign: 'GTT 18',
        lat: 45.07,
        lon: 7.68,
        altitude: 0,
        speed: 8,
        heading: 90,
        updatedAt: now,
        meta: { operator: 'GTT Torino', source: 'torino-gtt', routeId: '18' },
      },
      {
        id: 'flixbus-1',
        type: 'bus',
        callsign: 'FlixBus 412',
        lat: 45.12,
        lon: 7.75,
        altitude: 0,
        speed: 26,
        heading: 90,
        updatedAt: now,
        meta: {
          operator: 'FlixBus',
          source: 'europa-flixbus',
          city: 'Europa Intercity',
          routeId: 'N412',
          isLongDistance: true,
        },
      },
      {
        id: 'cotral-long-1',
        type: 'bus',
        callsign: 'Cotral RM-RI',
        lat: 42.1,
        lon: 12.7,
        altitude: 0,
        speed: 22,
        heading: 45,
        updatedAt: now,
        meta: {
          operator: 'Cotral',
          source: 'lazio-cotral',
          routeId: 'RM-RI',
          isLongDistance: true,
        },
      },
      {
        id: 'fr-9567',
        type: 'train',
        callsign: 'FR 9567',
        lat: 45.06,
        lon: 7.67,
        altitude: 0,
        speed: 45,
        heading: 90,
        updatedAt: now,
        meta: { operator: 'Trenitalia', source: 'italia-trenitalia', routeId: 'FR 9567' },
      },
    ]);

    const wideBbox = { minLat: 41.5, maxLat: 46.0, minLon: 7.0, maxLon: 13.5 };

    const wideResults = store.queryBBox(
      wideBbox,
      ['train', 'bus'],
      180,
      undefined,
      true,
    );
    const wideIds = wideResults.map((v) => v.id);
    expect(wideIds).toContain('flixbus-1');
    expect(wideIds).toContain('cotral-long-1');
    expect(wideIds).toContain('fr-9567');
    expect(wideIds).not.toContain('gtt-bus-1');

    const streetResults = store.queryBBox(
      wideBbox,
      ['train', 'bus'],
      380,
      undefined,
      false,
    );
    expect(streetResults.map((v) => v.id)).toContain('gtt-bus-1');
  });
});
