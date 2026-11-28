import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GtfsSqliteStore } from '../services/gtfsSqliteStore.js';
import type { CompactGtfsIndex } from '../utils/gtfsParser.js';

describe('GtfsSqliteStore', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    while (tmpDirs.length > 0) {
      const d = tmpDirs.pop()!;
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('persists CompactGtfsIndex to SQLite and queries stops, trips, shapes, and services', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-sqlite-test-'));
    tmpDirs.push(dir);

    const store = new GtfsSqliteStore({ cacheDir: dir, enabled: true });
    const idx: CompactGtfsIndex = {
      routes: new Map([
        ['R1', { shortName: '59', longName: 'Piazza Solferino - Druento', routeType: 3 }],
      ]),
      stops: new Map([
        ['S1', { name: 'Porta Nuova', code: '39', lat: 45.062, lon: 7.678 }],
        ['S2', { name: 'Solferino', code: '40', lat: 45.069, lon: 7.681 }],
        ['S3', { name: 'Far Away', lat: 46.5, lon: 9.0 }],
      ]),
      trips: new Map([
        ['T1', { routeId: 'R1', headsign: 'Druento', shapeId: 'SH1', directionId: 0, serviceId: 'SVC1' }],
      ]),
      routeFallbackTrips: new Map(),
      shapes: new Map([['SH1', new Float32Array([45.062, 7.678, 45.069, 7.681])]]),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['SVC1', { days: [true, true, true, true, true, false, false], startDate: '20260101', endDate: '20261231' }],
      ]),
      createdAt: Date.now(),
    };

    await store.saveCompactIndex('torino-gtt', 'https://example.com/gtfs.zip', idx);
    expect(store.hasDatabase('torino-gtt', 'https://example.com/gtfs.zip')).toBe(true);

    const bboxStops = store.queryStopsInBBox('torino-gtt', 45.05, 45.08, 7.66, 7.70);
    expect(bboxStops?.map((s) => s.stopId).sort()).toEqual(['S1', 'S2']);

    const ctx = store.getTripContext('torino-gtt', 'T1', '', '', 0, '');
    expect(ctx?.matchedExactTrip).toBe(true);
    expect(ctx?.routeMeta?.shortName).toBe('59');
    expect(ctx?.shape.length).toBe(2);
    expect(ctx?.shape[0][0]).toBeCloseTo(45.062, 3);

    const active = store.getActiveServiceIds('torino-gtt', '20261127', 4);
    expect(active?.has('SVC1')).toBe(true);

    store.closeAll();
  });
});
