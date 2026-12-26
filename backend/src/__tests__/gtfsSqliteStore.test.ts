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

  it('persists CompactGtfsIndex to SQLite, uses R-Tree + cached prepared statements, and provides zero-bloat lazy index view', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-sqlite-test-'));
    tmpDirs.push(dir);

    const store = new GtfsSqliteStore({ cacheDir: dir, enabled: true });
    const stops = new Map<string, { name: string; code?: string; lat: number; lon: number }>([
      ['S1', { name: 'Porta Nuova', code: '39', lat: 45.062, lon: 7.678 }],
      ['S2', { name: 'Solferino', code: '40', lat: 45.069, lon: 7.681 }],
      ['S3', { name: 'Far Away', lat: 46.5, lon: 9.0 }],
      ['S4', { name: 'San Nicolò', code: '41', lat: 45.2, lon: 7.8 }],
    ]);
    // Add 2,000 distributed stops to verify R-Tree index scaling and edge filtering
    for (let i = 0; i < 2000; i++) {
      const lat = 44.0 + (i % 50) * 0.04;
      const lon = 7.0 + Math.floor(i / 50) * 0.05;
      if (lat >= 45.05 && lat <= 45.08 && lon >= 7.66 && lon <= 7.7) continue;
      stops.set(`GRID_${i}`, { name: `Stop ${i}`, lat, lon });
    }

    const idx: CompactGtfsIndex = {
      routes: new Map([
        ['R1', { shortName: '59', longName: 'Piazza Solferino - Druento', routeType: 3 }],
        ['R2', { shortName: '5', longName: 'Piazza Arbarello - Orbassano', routeType: 3 }],
        ['R3', { shortName: '590', longName: 'Collegno Express', routeType: 3 }],
      ]),
      stops,
      trips: new Map([
        ['T1', { routeId: 'R1', headsign: 'Druento', shapeId: 'SH1', directionId: 0, serviceId: 'SVC1' }],
      ]),
      routeFallbackTrips: new Map(),
      shapes: new Map([['SH1', new Float32Array([45.062, 7.678, 45.069, 7.681])]]),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['SVC1', { days: [true, true, true, true, true, false, false], startDate: '20260101', endDate: '20261231' }],
      ]),
      metroStopIds: new Set(['S1']),
      createdAt: Date.now(),
    };

    await store.saveCompactIndex('torino-gtt', 'https://example.com/gtfs.zip', idx);
    expect(store.hasDatabase('torino-gtt', 'https://example.com/gtfs.zip')).toBe(true);

    const bboxStops = store.queryStopsInBBox('torino-gtt', 45.05, 45.08, 7.66, 7.70);
    expect(bboxStops?.map((s) => s.stopId).sort()).toEqual(['S1', 'S2']);
    expect(bboxStops?.find((s) => s.stopId === 'S1')?.isMetro).toBe(true);

    const ctx = store.getTripContext('torino-gtt', 'T1', '', '', 0, '');
    expect(ctx?.matchedExactTrip).toBe(true);
    expect(ctx?.routeMeta?.shortName).toBe('59');
    expect(ctx?.shape.length).toBe(2);
    expect(ctx?.shape[0][0]).toBeCloseTo(45.062, 3);

    const active = store.getActiveServiceIds('torino-gtt', '20261127', 4);
    expect(active?.has('SVC1')).toBe(true);

    // Diagnostics & cached prepared statements
    const diagBefore = store.getDiagnostics('torino-gtt');
    expect(diagBefore?.hasRtree).toBe(true);
    const stmtCountBefore = diagBefore?.cachedStatements ?? 0;

    // Zero-bloat Lazy Index View + repeated query memory stability test (500 iterations)
    const lazy = store.createLazyIndexView('torino-gtt', 'https://example.com/gtfs.zip', {
      lat: 45.065,
      lon: 7.68,
    });
    expect(lazy).not.toBeNull();
    expect(lazy!.stops.get('S1')?.name).toBe('Porta Nuova');
    expect(lazy!.trips.get('T1')?.routeId).toBe('R1');
    expect(lazy!.routes.get('R1')?.shortName).toBe('59');
    expect(lazy!.shapes.get('SH1')?.length).toBe(4);
    expect(lazy!.metroStopIds?.has('S1')).toBe(true);

    const nearbyIterIds = Array.from(lazy!.stops).map(([sid]) => sid).sort();
    expect(nearbyIterIds).toEqual(['S1', 'S2']);

    const heapBefore = process.memoryUsage().heapUsed;
    for (let i = 0; i < 500; i++) {
      const hits = store.queryStopsInBBox('torino-gtt', 45.05, 45.08, 7.66, 7.70);
      if (!hits || hits.length !== 2) throw new Error('Unexpected R-Tree hit count');
    }
    const heapAfter = process.memoryUsage().heapUsed;
    // 500 spatial queries should consume minimal transient heap (< 12 MB even without manual GC)
    expect(heapAfter - heapBefore).toBeLessThan(12 * 1024 * 1024);

    // Repeating same query must reuse cached prepared statements (count stabilizes quickly)
    const diagAfter = store.getDiagnostics('torino-gtt');
    expect(diagAfter?.cachedStatements).toBeGreaterThanOrEqual(stmtCountBefore);
    expect(diagAfter?.cachedStatements).toBeLessThanOrEqual(16);

    // Direct SQLite search (zero heap load, FTS5 diacritic-insensitive + ranked exact routes)
    const foundStops = store.searchStops('torino-gtt', 'nuova', 'nuova', 10);
    expect(foundStops).not.toBeNull();
    expect(foundStops!.map((s) => s.stopId)).toEqual(['S1']);
    expect(foundStops![0]?.meta.name).toBe('Porta Nuova');
    expect(foundStops![0]?.isMetro).toBe(true);

    const foundAccentStops = store.searchStops('torino-gtt', 'nicolo', 'nicolo', 10);
    expect(foundAccentStops?.map((s) => s.stopId)).toContain('S4');

    const foundRoutes = store.searchRoutes('torino-gtt', '5', false, 10);
    expect(foundRoutes).not.toBeNull();
    expect(foundRoutes!.map((r) => r.meta.shortName)).toEqual(['5', '59', '590']);

    // updateMetroStops marks newly resolved metro stops in SQLite without touching bus stops
    store.updateMetroStops('torino-gtt', new Set(['S2']));
    expect(store.getStop('torino-gtt', 'S2')?.isMetro).toBe(true);
    expect(store.getStop('torino-gtt', 'S4')?.isMetro).toBe(false);

    // Fallback trip context returns the matched fallback tripId when live tripId is missing
    const fallbackCtx = store.getTripContext('torino-gtt', 'UNKNOWN_TRIP', '', '59', 0, '');
    expect(fallbackCtx?.matchedExactTrip).toBe(false);
    expect(fallbackCtx?.tripId).toBe('T1');

    store.closeAll();
  });

  it('compacts v1 stop_times into A2 pattern-deduplicated schema v2 with exact query parity and B4 window lookup', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-sqlite-a2-'));
    tmpDirs.push(dir);
    const store = new GtfsSqliteStore({ cacheDir: dir, enabled: true });

    const stops = new Map<string, { name: string; lat: number; lon: number }>([
      ['S1', { name: 'Porta Nuova', lat: 45.062, lon: 7.678 }],
      ['S2', { name: 'Re Umberto', lat: 45.064, lon: 7.670 }],
      ['S3', { name: 'Vinzaglio', lat: 45.068, lon: 7.661 }],
    ]);
    const trips = new Map([
      ['T1', { routeId: 'R1', headsign: 'Fermi', shapeId: '', directionId: 0, serviceId: 'SVC1' }],
      ['T2', { routeId: 'R1', headsign: 'Fermi', shapeId: '', directionId: 0, serviceId: 'SVC1' }],
      ['T3', { routeId: 'R1', headsign: 'Fermi', shapeId: '', directionId: 0, serviceId: 'SVC1' }],
    ]);
    const idx: CompactGtfsIndex = {
      routes: new Map([['R1', { shortName: 'M1', longName: 'Lingotto - Fermi', routeType: 1 }]]),
      stops,
      trips,
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['SVC1', { days: [true, true, true, true, true, true, true], startDate: '20260101', endDate: '20261231' }],
      ]),
      createdAt: Date.now(),
    };
    const url = 'https://example.com/a2.zip';
    await store.saveCompactIndex('a2-test', url, idx);

    // Seed a legacy v1 stop_times table to verify compactV1FileToV2 migration + exact parity
    const Database = (await import('better-sqlite3')).default;
    const keyDir = fs.readdirSync(dir).find((d) => d.startsWith('url_'))!;
    const dbPath = path.join(dir, keyDir, 'gtfs.sqlite');
    const raw = new Database(dbPath);
    raw.exec(`
      CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, seq INTEGER NOT NULL, arrival_sec INTEGER);
      INSERT INTO stop_times VALUES
        ('T1', 'S1', 1, 28800), ('T1', 'S2', 2, 28920), ('T1', 'S3', 3, 29040),
        ('T2', 'S1', 1, 29400), ('T2', 'S2', 2, 29520), ('T2', 'S3', 3, 29640),
        ('T3', 'S1', 1, 36000), ('T3', 'S2', 2, 36120), ('T3', 'S3', 3, 36240);
      UPDATE meta SET value = '1' WHERE key = 'stopTimesReady';
      UPDATE meta SET value = '1' WHERE key = 'stopTimesSchemaVersion';
    `);
    raw.close();

    const stats = store.compactV1FileToV2(dbPath);
    expect(stats.trips).toBe(3);
    expect(stats.rawRows).toBe(9);
    // All 3 trips share identical (stop, seq, delta) pattern -> 1 unique pattern!
    expect(stats.patterns).toBe(1);

    const t2Rows = store.getTripStopTimes('a2-test', 'T2');
    expect(t2Rows).toEqual([
      { stopId: 'S1', sequence: 1, arrivalSec: 29400 },
      { stopId: 'S2', sequence: 2, arrivalSec: 29520 },
      { stopId: 'S3', sequence: 3, arrivalSec: 29640 },
    ]);

    const s2Arrivals = store.getStopsArrivals('a2-test', new Set(['S2']))?.get('S2');
    expect(s2Arrivals?.get('T1')?.sec).toBe(28920);
    expect(s2Arrivals?.get('T2')?.sec).toBe(29520);
    expect(s2Arrivals?.get('T3')?.sec).toBe(36120);

    // B4 window query: [28700, 29700] should return ONLY T1 & T2, excluding T3 (36000)
    const winTrips = store.getScheduledTripsInWindow('a2-test', new Set(['SVC1']), [[28700, 29700]]);
    expect(winTrips?.map((t) => t.tripId).sort()).toEqual(['T1', 'T2']);

    store.closeAll();
  });
});
