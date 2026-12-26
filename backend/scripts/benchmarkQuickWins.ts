import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createServerApp } from '../src/app.js';
import type { TransitFeedConfig } from '../src/config/transitFeeds.js';
import { AirportService } from '../src/services/airportService.js';
import { AlertsService } from '../src/services/alertsService.js';
import { FlightEnrichmentService } from '../src/services/flightEnrichmentService.js';
import { FuelPriceService } from '../src/services/fuelPriceService.js';
import { GbfsService, type GbfsSystemConfig } from '../src/services/gbfsService.js';
import { GeocodingService } from '../src/services/geocodingService.js';
import { GtfsDiskCache } from '../src/services/gtfsDiskCache.js';
import { GtfsSqliteStore } from '../src/services/gtfsSqliteStore.js';
import { RouteService } from '../src/services/routeService.js';
import { TripPlannerService } from '../src/services/tripPlannerService.js';
import { ViaggiatrenoService } from '../src/services/viaggiatrenoService.js';
import { WebcamService } from '../src/services/webcamService.js';
import { InMemorySpatialStore } from '../src/store/spatialStore.js';
import type {
  BoundingBox,
  CompactGtfsIndex,
  GtfsRouteMeta,
  GtfsStopMeta,
  GtfsTripMeta,
  VehicleRecord,
  VehicleType,
} from '../src/types.js';
import { getZonedDayInfo, parseCsvLine } from '../src/utils/gtfsParser.js';
import { ScheduleWorker } from '../src/workers/scheduleWorker.js';
import Database from 'better-sqlite3';

interface BenchmarkResult {
  id: string;
  name: string;
  category: 'cpu' | 'sqlite' | 'network' | 'stability';
  unit: string;
  meanMs: number;
  p50Ms: number;
  p95Ms: number;
  opsPerSec: number;
  extraMetrics: Record<string, number | string | boolean>;
  checks: Record<string, boolean>;
}

function stats(samples: number[]): { meanMs: number; p50Ms: number; p95Ms: number; opsPerSec: number } {
  const sorted = [...samples].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const meanMs = sum / Math.max(1, sorted.length);
  const p50Ms = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const p95Ms = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
  const opsPerSec = meanMs > 0 ? 1000 / meanMs : 0;
  return {
    meanMs: Number(meanMs.toFixed(3)),
    p50Ms: Number(p50Ms.toFixed(3)),
    p95Ms: Number(p95Ms.toFixed(3)),
    opsPerSec: Number(opsPerSec.toFixed(1)),
  };
}

function parseOutArg(): string {
  const idx = process.argv.indexOf('--out');
  if (idx >= 0 && process.argv[idx + 1]) {
    return path.resolve(process.argv[idx + 1]);
  }
  return path.resolve(os.tmpdir(), 'quickwins-bench.json');
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

async function benchSpatialQueryUrban(): Promise<BenchmarkResult> {
  const store = new InMemorySpatialStore(600_000);
  const rng = makeRng(42);
  const sources = ['torino-gtt', 'milano-atm', 'roma-atac', 'bologna-tper', 'genova-amt', 'napoli-anm', 'venezia-actv', 'italia-trenitalia'];
  const types: VehicleType[] = ['bus', 'bus', 'bus', 'tram', 'train', 'metro', 'aircraft', 'ship'];
  const cities: Array<[number, number]> = [
    [45.07, 7.68],
    [45.46, 9.19],
    [41.90, 12.49],
    [44.49, 11.34],
    [44.41, 8.93],
    [40.85, 14.27],
    [45.44, 12.33],
    [43.77, 11.25],
  ];
  const now = Date.now();
  const batch: VehicleRecord[] = [];
  for (let i = 0; i < 12_000; i++) {
    const cityIdx = i % cities.length;
    const [cLat, cLon] = cities[cityIdx];
    const spread = i % 10 === 0 ? 4.0 : 0.25;
    batch.push({
      id: `v:${sources[cityIdx]}:${i}`,
      type: types[i % types.length],
      callsign: `L${(i % 90) + 1}`,
      lat: cLat + (rng() - 0.5) * spread,
      lon: cLon + (rng() - 0.5) * spread,
      altitude: 0,
      speed: 8 + rng() * 15,
      heading: Math.floor(rng() * 360),
      updatedAt: now,
      meta: { source: sources[cityIdx], routeId: `R${i % 40}` },
    });
  }
  store.upsertBatch(batch);

  const urbanBoxes: BoundingBox[] = [
    { minLat: 45.02, maxLat: 45.12, minLon: 7.62, maxLon: 7.74 },
    { minLat: 45.42, maxLat: 45.52, minLon: 9.12, maxLon: 9.26 },
    { minLat: 41.84, maxLat: 41.96, minLon: 12.42, maxLon: 12.56 },
  ];
  const regionalBox: BoundingBox = { minLat: 44.0, maxLat: 46.2, minLon: 6.5, maxLon: 12.8 };

  // Warmup
  for (let i = 0; i < 20; i++) {
    store.queryBBox(urbanBoxes[i % 3], ['bus', 'tram', 'train', 'metro'], 400);
  }

  const samples: number[] = [];
  let totalReturned = 0;
  for (let i = 0; i < 250; i++) {
    const t0 = performance.now();
    const res = store.queryBBox(urbanBoxes[i % 3], ['bus', 'tram', 'train', 'metro'], 400);
    samples.push(performance.now() - t0);
    totalReturned += res.length;
  }
  for (let i = 0; i < 120; i++) {
    const t0 = performance.now();
    const res = store.queryBBox(regionalBox, ['bus', 'tram', 'train', 'metro', 'aircraft', 'ship'], 400);
    samples.push(performance.now() - t0);
    totalReturned += res.length;
  }

  const fullGlobeCount = store.queryBBox(
    { minLat: -85, maxLat: 85, minLon: -185, maxLon: 185 },
    undefined,
    20_000,
  ).length;

  return {
    id: 'spatial_query_urban',
    name: 'SpatialStore queryBBox (12k veicoli, urban + quota)',
    category: 'cpu',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      vehiclesSeeded: 12_000,
      queriesRun: samples.length,
      avgReturned: Number((totalReturned / samples.length).toFixed(1)),
      fullGlobeWrapReturned: fullGlobeCount,
    },
    checks: {
      fullGlobeWrapOk: fullGlobeCount === 12_000,
    },
  };
}

async function benchStopsBBoxTwins(): Promise<BenchmarkResult> {
  const store = new InMemorySpatialStore(600_000);
  const feedCfg: TransitFeedConfig = {
    id: 'bench-stops',
    name: 'Bench Stops',
    operator: 'BENCH',
    city: 'Torino',
    defaultType: 'bus',
    enabled: true,
    staticGtfsUrl: 'http://localhost:0/bench-stops.zip',
    coverageBbox: { minLat: 45.0, maxLat: 45.15, minLon: 7.6, maxLon: 7.8 },
    classify: () => ({ type: 'bus', cleanRoute: '1' }),
  };
  const rs = new RouteService(store, [feedCfg], {
    diskCache: new GtfsDiskCache({ enabled: false }),
  });
  const stops = new Map<string, GtfsStopMeta>();
  const rng = makeRng(101);
  for (let i = 0; i < 600; i++) {
    const lat = 45.02 + rng() * 0.1;
    const lon = 7.62 + rng() * 0.12;
    stops.set(`S${i}_A`, { name: `Fermata ${i}`, lat, lon, locationType: 0 });
    stops.set(`S${i}_B`, { name: `Fermata ${i}`, lat: lat + 0.00025, lon: lon + 0.0002, locationType: 0 });
  }
  const idx: CompactGtfsIndex = {
    stops,
    trips: new Map(),
    routes: new Map(),
    shapes: new Map(),
    routeFallbackTrips: new Map(),
    hasMetroRoutes: false,
    createdAt: Date.now(),
  };
  rs.seedStaticIndex('bench-stops', idx);

  const bboxBase: BoundingBox = { minLat: 45.01, maxLat: 45.13, minLon: 7.61, maxLon: 7.75 };
  // Warmup
  await rs.getStopsInBoundsDetailed(bboxBase, 1200);

  const samples: number[] = [];
  let lastCount = 0;
  let lastTwinStops = 0;
  for (let i = 0; i < 15; i++) {
    (rs as any).stopsBBoxCache.clear();
    const t0 = performance.now();
    const res = await rs.getStopsInBoundsDetailed(bboxBase, 1200);
    samples.push(performance.now() - t0);
    lastCount = res.stops.length;
    lastTwinStops = res.stops.filter((s) => (s.twinCount ?? 0) > 1).length;
  }

  return {
    id: 'stops_bbox_twins',
    name: 'RouteService getStopsInBoundsDetailed (1.2k fermate twins)',
    category: 'cpu',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      stopsSeeded: 1200,
      returnedStops: lastCount,
      twinAnnotatedStops: lastTwinStops,
    },
    checks: {
      twinsDetected: lastTwinStops >= 1000,
    },
  };
}

function buildTempSqliteScheduleDb(tmpDir: string, feedId: string, url: string) {
  const sqlite = new GtfsSqliteStore({ enabled: true, cacheDir: tmpDir });
  const stops = new Map<string, GtfsStopMeta>();
  for (let i = 0; i < 25; i++) {
    stops.set(`S_${i}`, { name: `Stop ${i}`, lat: 45.05 + i * 0.002, lon: 7.66 + i * 0.002, locationType: 0 });
  }
  stops.set('S_HUB', { name: 'Central Hub', lat: 45.062, lon: 7.678, locationType: 0 });

  const routes = new Map<string, GtfsRouteMeta>();
  routes.set('R_M1', { shortName: 'M1', longName: 'Linea M1', routeType: 1 });
  routes.set('R_B1', { shortName: '1', longName: 'Linea 1', routeType: 3 });

  const shapes = new Map<string, Float32Array>();
  const trips = new Map<string, GtfsTripMeta>();
  for (let s = 0; s < 40; s++) {
    const arr = new Float32Array(800); // 400 lat/lon points
    for (let p = 0; p < 400; p++) {
      arr[p * 2] = 45.05 + p * 0.0001;
      arr[p * 2 + 1] = 7.66 + p * 0.0001;
    }
    shapes.set(`SH_${s}`, arr);
  }
  for (let t = 0; t < 800; t++) {
    trips.set(`T_${t}`, {
      routeId: t % 2 === 0 ? 'R_M1' : 'R_B1',
      serviceId: 'SVC_DAILY',
      headsign: `Capolinea ${t % 4}`,
      directionId: t % 2,
      shapeId: `SH_${t % 40}`,
    });
  }

  const calendar = new Map([
    [
      'SVC_DAILY',
      {
        days: [true, true, true, true, true, true, true] as [boolean, boolean, boolean, boolean, boolean, boolean, boolean],
        startDate: '20260101',
        endDate: '20271231',
      },
    ],
  ]);

  const idx: CompactGtfsIndex = {
    stops,
    trips,
    routes,
    shapes,
    routeFallbackTrips: new Map(),
    agencyTimezone: 'Europe/Rome',
    calendar,
    hasMetroRoutes: true,
    createdAt: Date.now(),
  };

  return { sqlite, idx };
}

async function benchScheduleArrivalsSqlite(tmpDir: string): Promise<BenchmarkResult> {
  const feedId = 'bench-sched';
  const url = 'https://bench.local/sched.zip';
  const { sqlite, idx } = buildTempSqliteScheduleDb(tmpDir, feedId, url);
  await sqlite.saveCompactIndex(feedId, url, idx, { forceResetStopTimes: true });

  // Seed v2 stop_times patterns directly in SQLite (600 trips passing S_HUB)
  const dbPath = (sqlite as any).dbPath((sqlite as any).getStorageKey(feedId, url)) as string;
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS st_patterns (pattern_id INTEGER PRIMARY KEY, stop_rids BLOB NOT NULL, seqs BLOB NOT NULL, deltas BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS st_pattern_stops (stop_rid INTEGER NOT NULL, pattern_id INTEGER NOT NULL, stop_idx INTEGER NOT NULL, delta_sec INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (stop_rid, pattern_id, stop_idx)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS st_trip_patterns (trip_rid INTEGER PRIMARY KEY, pattern_id INTEGER NOT NULL, start_sec INTEGER NOT NULL, end_sec INTEGER NOT NULL);
    `);
    const hubRow = db.prepare("SELECT rowid AS rid FROM stops WHERE stop_id = 'S_HUB'").get() as { rid: number };
    const otherRows = db.prepare("SELECT rowid AS rid FROM stops WHERE stop_id != 'S_HUB' LIMIT 5").all() as Array<{ rid: number }>;
    const stopRids = new Int32Array([otherRows[0].rid, hubRow.rid, otherRows[1].rid]);
    const seqs = new Int32Array([1, 2, 3]);
    const deltas = new Int32Array([0, 180, 360]);
    db.prepare('INSERT OR REPLACE INTO st_patterns (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)').run(
      1,
      Buffer.from(stopRids.buffer),
      Buffer.from(seqs.buffer),
      Buffer.from(deltas.buffer),
    );
    db.prepare('INSERT OR REPLACE INTO st_pattern_stops (stop_rid, pattern_id, stop_idx, delta_sec, seq) VALUES (?, ?, ?, ?, ?)').run(
      hubRow.rid,
      1,
      1,
      180,
      2,
    );
    const insTp = db.prepare('INSERT OR REPLACE INTO st_trip_patterns (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)');
    const tripRows = db.prepare('SELECT rowid AS rid FROM trips ORDER BY rowid LIMIT 600').all() as Array<{ rid: number }>;
    db.transaction(() => {
      tripRows.forEach((tr, i) => {
        const startSec = 21_600 + i * 90;
        insTp.run(tr.rid, 1, startSec, startSec + 360);
      });
    })();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesSchemaVersion', '2')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1')").run();
    db.exec('CREATE INDEX IF NOT EXISTS idx_stp_pat ON st_trip_patterns(pattern_id);');
    db.exec('CREATE INDEX IF NOT EXISTS idx_stp_window ON st_trip_patterns(start_sec, end_sec);');
  } finally {
    db.close();
  }

  // Reopen cleanly via sqlite store
  sqlite.closeAll();
  const routesMap = sqlite.getFeedRoutes(feedId)!;
  const store = new InMemorySpatialStore(600_000);
  const feedCfg: TransitFeedConfig = {
    id: feedId,
    name: 'Bench Sched',
    operator: 'BENCH',
    city: 'Torino',
    defaultType: 'metro',
    enabled: true,
    staticGtfsUrl: url,
    schedule: { mode: 'metro-only', loadPriority: 1 },
    classify: (_r, sn) => ({ type: 'metro', cleanRoute: sn || 'M1' }),
  };
  const fakeRs = {
    getSqliteStore: () => sqlite,
    registerStopTypeOverrides: () => {},
    getStopTypeOverrides: () => undefined,
    registerLiveRouteProvider: () => {},
    registerScheduledStopProvider: () => {},
    registerScheduledTripProvider: () => {},
  } as unknown as RouteService;
  const sw = new ScheduleWorker(store, fakeRs, { scheduleFeeds: [feedCfg], tflFeeds: [] });
  (sw as any).windowedFeeds.push({
    cfg: feedCfg,
    sqliteFeedId: feedId,
    agencyTimezone: 'Europe/Rome',
    routes: routesMap,
    allowedRouteIds: new Set(['R_M1', 'R_B1']),
    activeDateKey: '',
    activeServices: new Set(['SVC_DAILY']),
    windowTrips: [],
    windowTripsById: new Map(),
    windowStops: new Map(),
    lastWindowRefreshMs: Date.now(),
    rtUpdates: new Map(),
  });

  const fixedNow = Date.parse('2026-12-26T10:00:00Z');
  // Warmup
  sw.getScheduledStopArrivals(feedId, 'S_HUB', fixedNow);

  const samples: number[] = [];
  let returnedCount = 0;
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    const res = sw.getScheduledStopArrivals(feedId, 'S_HUB', fixedNow);
    samples.push(performance.now() - t0);
    returnedCount = res.length;
  }

  sqlite.closeAll();
  return {
    id: 'schedule_arrivals_sqlite',
    name: 'ScheduleWorker getScheduledStopArrivals (600 trip SQLite)',
    category: 'sqlite',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      tripsAtHub: 600,
      returnedArrivals: returnedCount,
      shapePointsPerTrip: 400,
    },
    checks: {
      hasArrivals: returnedCount > 0,
    },
  };
}

async function benchScheduleDoubleLoad(tmpDir: string): Promise<BenchmarkResult> {
  const feedId = 'bench-dbl';
  const url = 'https://bench.local/dbl.zip';
  const { sqlite, idx } = buildTempSqliteScheduleDb(tmpDir, feedId, url);
  await sqlite.saveCompactIndex(feedId, url, idx, { forceResetStopTimes: true });
  const dbPath = (sqlite as any).dbPath((sqlite as any).getStorageKey(feedId, url)) as string;
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS st_patterns (pattern_id INTEGER PRIMARY KEY, stop_rids BLOB NOT NULL, seqs BLOB NOT NULL, deltas BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS st_pattern_stops (stop_rid INTEGER NOT NULL, pattern_id INTEGER NOT NULL, stop_idx INTEGER NOT NULL, delta_sec INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (stop_rid, pattern_id, stop_idx)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS st_trip_patterns (trip_rid INTEGER PRIMARY KEY, pattern_id INTEGER NOT NULL, start_sec INTEGER NOT NULL, end_sec INTEGER NOT NULL);
      INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1');
      INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesSchemaVersion', '2');
      INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1');
    `);
    const hubRow = db.prepare("SELECT rowid AS rid FROM stops WHERE stop_id = 'S_HUB'").get() as { rid: number };
    const otherRows = db.prepare("SELECT rowid AS rid FROM stops WHERE stop_id != 'S_HUB' LIMIT 2").all() as Array<{ rid: number }>;
    const stopRids = new Int32Array([otherRows[0].rid, hubRow.rid, otherRows[1].rid]);
    const seqs = new Int32Array([1, 2, 3]);
    const deltas = new Int32Array([0, 180, 360]);
    db.prepare('INSERT OR REPLACE INTO st_patterns (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)').run(
      1,
      Buffer.from(stopRids.buffer),
      Buffer.from(seqs.buffer),
      Buffer.from(deltas.buffer),
    );
    db.prepare('INSERT OR REPLACE INTO st_pattern_stops (stop_rid, pattern_id, stop_idx, delta_sec, seq) VALUES (?, ?, ?, ?, ?)').run(
      hubRow.rid,
      1,
      1,
      180,
      2,
    );
    const tr = db.prepare('SELECT rowid AS rid FROM trips LIMIT 1').get() as { rid: number };
    db.prepare('INSERT OR REPLACE INTO st_trip_patterns (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)').run(
      tr.rid,
      1,
      36_000,
      36_360,
    );
  } finally {
    db.close();
  }
  sqlite.closeAll();

  const store = new InMemorySpatialStore(600_000);
  const feedCfg: TransitFeedConfig = {
    id: feedId,
    name: 'Bench Double',
    operator: 'BENCH',
    city: 'Torino',
    defaultType: 'metro',
    enabled: true,
    staticGtfsUrl: url,
    schedule: { mode: 'metro-only', loadPriority: 1 },
    classify: (_r, sn) => ({ type: 'metro', cleanRoute: sn || 'M1' }),
  };
  const fakeRs = {
    getSqliteStore: () => sqlite,
    registerStopTypeOverrides: () => {},
    getStopTypeOverrides: () => undefined,
    registerLiveRouteProvider: () => {},
    registerScheduledStopProvider: () => {},
    registerScheduledTripProvider: () => {},
  } as unknown as RouteService;

  const origSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((fn: (...args: any[]) => void, _ms?: number, ...args: any[]) =>
    origSetTimeout(fn, 0, ...args)) as typeof setTimeout;
  const origSqliteEnv = process.env.GTFS_SQLITE_ENABLED;
  process.env.GTFS_SQLITE_ENABLED = 'true';

  const t0 = performance.now();
  const sw = new ScheduleWorker(store, fakeRs, { scheduleFeeds: [feedCfg], tflFeeds: [] });
  let windowedCount = 0;
  try {
    await (sw as any).initScheduleFeeds();
    windowedCount = (sw as any).windowedFeeds.length;
  } finally {
    globalThis.setTimeout = origSetTimeout;
    if (origSqliteEnv === undefined) delete process.env.GTFS_SQLITE_ENABLED;
    else process.env.GTFS_SQLITE_ENABLED = origSqliteEnv;
    sw.stop();
    sqlite.closeAll();
  }
  const dt = performance.now() - t0;

  return {
    id: 'schedule_double_load',
    name: 'ScheduleWorker initScheduleFeeds (no duplicate load)',
    category: 'stability',
    unit: 'feeds',
    meanMs: Number(dt.toFixed(3)),
    p50Ms: Number(dt.toFixed(3)),
    p95Ms: Number(dt.toFixed(3)),
    opsPerSec: 0,
    extraMetrics: {
      windowedFeedsLoaded: windowedCount,
      expectedFeeds: 1,
    },
    checks: {
      noDuplicateLoad: windowedCount === 1,
    },
  };
}

async function benchSqliteSearchAndServices(tmpDir: string): Promise<BenchmarkResult> {
  const feedId = 'bench-sql';
  const url = 'https://bench.local/sql.zip';
  const sqlite = new GtfsSqliteStore({ enabled: true, cacheDir: tmpDir });
  const stops = new Map<string, GtfsStopMeta>();
  for (let i = 0; i < 6_000; i++) {
    stops.set(`ST_${i}`, {
      name: `Piazza Stazione ${i}`,
      code: `C${i}`,
      lat: 45.0 + (i % 100) * 0.002,
      lon: 7.5 + Math.floor(i / 100) * 0.002,
      locationType: 0,
    });
  }
  const calendarDates = new Map<string, Array<{ date: string; exceptionType: 1 | 2 }>>();
  for (let s = 0; s < 200; s++) {
    const arr: Array<{ date: string; exceptionType: 1 | 2 }> = [];
    for (let d = 0; d < 300; d++) {
      const m = String(Math.floor(d / 28) + 1).padStart(2, '0');
      const day = String((d % 28) + 1).padStart(2, '0');
      arr.push({ date: `2026${m}${day}`, exceptionType: d % 2 === 0 ? 1 : 2 });
    }
    calendarDates.set(`SVC_${s}`, arr);
  }
  const idx: CompactGtfsIndex = {
    stops,
    trips: new Map(),
    routes: new Map(),
    shapes: new Map(),
    routeFallbackTrips: new Map(),
    calendarDates,
    hasMetroRoutes: false,
    createdAt: Date.now(),
  };
  await sqlite.saveCompactIndex(feedId, url, idx, { forceResetStopTimes: true });

  // Warmup
  sqlite.getActiveServiceIds(feedId, '20260512', 1);
  sqlite.searchStops(feedId, 'zzznonexistent', 10);

  const svcSamples: number[] = [];
  for (let i = 0; i < 100; i++) {
    const m = String((i % 10) + 1).padStart(2, '0');
    const t0 = performance.now();
    sqlite.getActiveServiceIds(feedId, `2026${m}15`, i % 7);
    svcSamples.push(performance.now() - t0);
  }

  const searchSamples: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    sqlite.searchStops(feedId, 'zzznonexistent', 10);
    searchSamples.push(performance.now() - t0);
  }

  // Test unaligned Int32Array buffer handling
  let unalignedBlobSafe = false;
  try {
    const raw = Buffer.alloc(17);
    raw.writeInt32LE(42, 1);
    const sliced = raw.subarray(1); // byteOffset % 4 === 1
    const mod = (await import('../src/services/gtfsSqliteStore.js')) as Record<string, unknown>;
    if (typeof mod.toAlignedInt32Array === 'function') {
      const arr = (mod.toAlignedInt32Array as (b: Buffer) => Int32Array)(sliced);
      unalignedBlobSafe = arr[0] === 42;
    } else {
      // Simulate current raw Int32Array constructor used in gtfsSqliteStore.ts
      const arr = new Int32Array(sliced.buffer, sliced.byteOffset, Math.floor(sliced.byteLength / 4));
      unalignedBlobSafe = arr[0] === 42;
    }
  } catch {
    unalignedBlobSafe = false;
  }

  sqlite.closeAll();
  const svcStats = stats(svcSamples);
  const searchStats = stats(searchSamples);
  const combinedMean = Number((svcStats.meanMs + searchStats.meanMs).toFixed(3));
  const combinedP95 = Number((svcStats.p95Ms + searchStats.p95Ms).toFixed(3));

  return {
    id: 'sqlite_search_and_services',
    name: 'GtfsSqliteStore (60k exceptions + searchStops miss)',
    category: 'sqlite',
    unit: 'ms',
    meanMs: combinedMean,
    p50Ms: Number((svcStats.p50Ms + searchStats.p50Ms).toFixed(3)),
    p95Ms: combinedP95,
    opsPerSec: combinedMean > 0 ? Number((1000 / combinedMean).toFixed(1)) : 0,
    extraMetrics: {
      activeSvcMeanMs: svcStats.meanMs,
      activeSvcP95Ms: svcStats.p95Ms,
      searchMissMeanMs: searchStats.meanMs,
      searchMissP95Ms: searchStats.p95Ms,
      unalignedBlobSafe,
    },
    checks: {
      unalignedBlobSafe,
    },
  };
}

async function benchGtfsParserHotpaths(): Promise<BenchmarkResult> {
  const sampleLines: string[] = [];
  for (let i = 0; i < 1000; i++) {
    if (i % 50 === 0) {
      sampleLines.push(`T_${i},08:12:30,08:13:00,S_${i},${i % 40},"Piazza, ""Roma""",0,0`);
    } else {
      sampleLines.push(`T_${i},08:12:30,08:13:00,S_${i},${i % 40},1,0,0`);
    }
  }

  // Warmup
  for (let i = 0; i < 2000; i++) parseCsvLine(sampleLines[i % sampleLines.length]);

  const csvSamples: number[] = [];
  const rounds = 5;
  const rowsPerRound = 30_000;
  let sink = 0;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let i = 0; i < rowsPerRound; i++) {
      sink += parseCsvLine(sampleLines[i % sampleLines.length]).length;
    }
    csvSamples.push(performance.now() - t0);
  }

  const tzT0 = performance.now();
  const baseNow = Date.parse('2026-12-26T10:00:00Z');
  for (let i = 0; i < 3_000; i++) {
    sink += getZonedDayInfo('Europe/Rome', baseNow + i * 1000).weekdayIdx;
  }
  const tzTotalMs = performance.now() - tzT0;

  // DST spring-forward check: 2026-03-29 in Europe/Rome (clocks jump 02:00 CET -> 03:00 CEST)
  // After the jump (18:00Z = 20:00 CEST): local noon = 2026-03-29T10:00:00Z, minus 12h = 2026-03-28T22:00:00Z
  // (Buggy nowMs - secOfDay*1000 computes 2026-03-28T23:00:00Z -> off by +60 min!)
  const dstInfo = getZonedDayInfo('Europe/Rome', Date.parse('2026-03-29T18:00:00Z'));
  const expectedMidnight = Date.parse('2026-03-28T22:00:00Z');
  const dstMidnightOk = dstInfo.midnightEpochMs === expectedMidnight;

  const csvMeanMs = stats(csvSamples).meanMs;
  const totalCombinedMs = csvMeanMs + tzTotalMs / rounds;
  return {
    id: 'gtfs_parser_hotpaths',
    name: 'GTFS Parser (150k CSV rows + 3k TZ calls)',
    category: 'cpu',
    unit: 'ms',
    meanMs: Number(totalCombinedMs.toFixed(3)),
    p50Ms: Number((stats(csvSamples).p50Ms + tzTotalMs / rounds).toFixed(3)),
    p95Ms: Number((stats(csvSamples).p95Ms + tzTotalMs / rounds).toFixed(3)),
    opsPerSec: Number((rowsPerRound / (csvMeanMs / 1000)).toFixed(0)),
    extraMetrics: {
      csv30kRowsMeanMs: Number(csvMeanMs.toFixed(2)),
      tz3kCallsTotalMs: Number(tzTotalMs.toFixed(2)),
      csvRowsPerSec: Number((rowsPerRound / (csvMeanMs / 1000)).toFixed(0)),
      dstMidnightErrorMin: Number(((dstInfo.midnightEpochMs - expectedMidnight) / 60_000).toFixed(1)),
      sink,
    },
    checks: {
      dstNoonMinus12hOk: dstMidnightOk,
    },
  };
}

async function benchStaticIndexSqliteThrash(tmpDir: string): Promise<BenchmarkResult> {
  const feedId = 'bench-thrash';
  const url = 'https://bench.local/thrash.zip';
  const sqlite = new GtfsSqliteStore({ enabled: true, cacheDir: tmpDir });
  const diskCache = new GtfsDiskCache({ enabled: true, cacheDir: tmpDir });

  const stops = new Map<string, GtfsStopMeta>([
    ['S1', { name: 'Porta Nuova', lat: 45.062, lon: 7.678 }],
  ]);
  const idx: CompactGtfsIndex = {
    stops,
    trips: new Map(),
    routes: new Map(),
    shapes: new Map(),
    routeFallbackTrips: new Map(),
    hasMetroRoutes: false,
    createdAt: Date.now() - 48 * 3600_000,
  };
  await sqlite.saveCompactIndex(feedId, url, idx, { forceResetStopTimes: true });
  await diskCache.saveCompiledIndex(feedId, url, idx);

  // Backdate SQLite savedAt to 48h ago (> STATIC_TTL_MS 30h)
  const db = new Database((sqlite as any).dbPath((sqlite as any).getStorageKey(feedId, url)) as string);
  try {
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('savedAt', ?)").run(
      String(Date.now() - 48 * 3600_000),
    );
  } finally {
    db.close();
  }
  sqlite.closeAll();

  const store = new InMemorySpatialStore(600_000);
  const feedCfg: TransitFeedConfig = {
    id: feedId,
    name: 'Bench Thrash',
    operator: 'BENCH',
    city: 'Torino',
    defaultType: 'bus',
    enabled: true,
    staticGtfsUrl: url,
    classify: () => ({ type: 'bus', cleanRoute: '1' }),
  };
  const rs = new RouteService(store, [feedCfg], { diskCache });
  (rs as any).sqliteStore = sqlite;

  let diskLoads = 0;
  let lazyViewsCreated = 0;
  const origDisk = diskCache.loadCompiledIndex.bind(diskCache);
  diskCache.loadCompiledIndex = async (...args) => {
    diskLoads++;
    return origDisk(...args);
  };
  const origLazy = sqlite.createLazyIndexView.bind(sqlite);
  sqlite.createLazyIndexView = (...args) => {
    lazyViewsCreated++;
    return origLazy(...args);
  };

  const samples: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    await (rs as any).loadStaticIndex(feedCfg);
    samples.push(performance.now() - t0);
  }
  sqlite.closeAll();

  return {
    id: 'static_index_sqlite_thrash',
    name: 'RouteService loadStaticIndex (SQLite >30h vs .v8.gz)',
    category: 'sqlite',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      calls: 40,
      diskV8Loads: diskLoads,
      lazyViewsCreated,
    },
    checks: {
      sqlitePrioritizedOverV8: diskLoads === 0 && lazyViewsCreated >= 1,
      noThrashing: lazyViewsCreated <= 1 && diskLoads === 0,
    },
  };
}

async function benchStopArrivalsConcurrency(): Promise<BenchmarkResult> {
  const origVitest = process.env.VITEST;
  delete process.env.VITEST;
  try {
    const store = new InMemorySpatialStore(600_000);
    const feedCfg: TransitFeedConfig = {
      id: 'bench-arr',
      name: 'Bench Arr',
      operator: 'TRENITALIA',
      city: 'Torino',
      defaultType: 'train',
      enabled: true,
      staticGtfsUrl: 'http://localhost:0/bench-arr.zip',
      classify: () => ({ type: 'train', cleanRoute: 'REG' }),
    };
    const stops = new Map<string, GtfsStopMeta>();
    stops.set('S_RAIL', { name: 'Torino Porta Nuova', lat: 45.062, lon: 7.678, locationType: 1 });
    for (let i = 1; i <= 16; i++) {
      stops.set(`S_RAIL:platform:${i}`, {
        name: 'Torino Porta Nuova',
        lat: 45.062 + i * 0.0001,
        lon: 7.678 + i * 0.0001,
        locationType: 0,
        parentStation: 'S_RAIL',
      });
    }
    const now = Date.now();
    for (let i = 0; i < 1_500; i++) {
      store.upsert({
        id: `v:bench-arr:${i}`,
        type: 'train',
        callsign: `REG ${i}`,
        lat: 45.05 + (i % 30) * 0.005,
        lon: 7.65 + Math.floor(i / 30) * 0.005,
        altitude: 0,
        speed: 12,
        heading: 90,
        updatedAt: now,
        meta: {
          source: 'bench-arr',
          routeId: `R${i % 10}`,
          stopId: `S_RAIL:platform:${(i % 16) + 1}`,
          tripId: `T_${i}`,
        },
      });
    }

    const rs = new RouteService(store, [feedCfg], {
      diskCache: new GtfsDiskCache({ enabled: false }),
    });
    rs.seedStaticIndex('bench-arr', {
      stops,
      trips: new Map(),
      routes: new Map(),
      shapes: new Map(),
      routeFallbackTrips: new Map(),
      hasMetroRoutes: false,
      createdAt: Date.now(),
    });

    let computeCalls = 0;
    const origCompute = (rs as any).computeStopArrivals.bind(rs);
    (rs as any).computeStopArrivals = async (...args: any[]) => {
      computeCalls++;
      return origCompute(...args);
    };

    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: 8 }, () =>
        rs.getStopArrivals('S_RAIL', {
          feedId: 'bench-arr',
          lat: 45.062,
          lon: 7.678,
          name: 'Torino Porta Nuova',
          includeSiblings: true,
        }),
      ),
    );
    const wallMs = performance.now() - t0;

    return {
      id: 'stop_arrivals_concurrency',
      name: 'RouteService getStopArrivals (8 concorrenti, 16 binari)',
      category: 'cpu',
      unit: 'ms',
      meanMs: Number(wallMs.toFixed(3)),
      p50Ms: Number(wallMs.toFixed(3)),
      p95Ms: Number(wallMs.toFixed(3)),
      opsPerSec: wallMs > 0 ? Number((8000 / wallMs).toFixed(1)) : 0,
      extraMetrics: {
        concurrentRequests: 8,
        computeCalls,
        siblingPlatforms: 16,
      },
      checks: {
        inFlightCoalesced: computeCalls === 1,
      },
    };
  } finally {
    if (origVitest === undefined) delete process.env.VITEST;
    else process.env.VITEST = origVitest;
  }
}

async function benchGeocodingPhotonFirst(): Promise<BenchmarkResult> {
  let photonCalls = 0;
  let nominatimCalls = 0;
  let mode: 'ok' | 'rate_limit' = 'ok';

  const mockFetch = (async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('photon.komoot.io')) {
      photonCalls++;
      await new Promise((r) => setTimeout(r, 20));
      if (mode === 'rate_limit') return new Response('Too Many Requests', { status: 429 });
      return Response.json({
        features: Array.from({ length: 5 }, (_, i) => ({
          geometry: { coordinates: [7.68 + i * 0.001, 45.07 + i * 0.001] },
          properties: { osm_id: 100 + i, name: `Via Roma ${i + 1}`, city: 'Torino', country: 'Italia' },
        })),
      });
    }
    if (url.includes('nominatim.openstreetmap.org')) {
      nominatimCalls++;
      await new Promise((r) => setTimeout(r, 140));
      if (mode === 'rate_limit') return new Response('Too Many Requests', { status: 429 });
      return Response.json(
        Array.from({ length: 5 }, (_, i) => ({
          place_id: 200 + i,
          lat: String(45.07 + i * 0.001),
          lon: String(7.68 + i * 0.001),
          display_name: `Via Roma ${i + 1}, Torino, Italia`,
          name: `Via Roma ${i + 1}`,
          type: 'street',
        })),
      );
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const origFetch = globalThis.fetch;
  globalThis.fetch = mockFetch;
  const geo = new GeocodingService();
  let wallMs = 0;
  let poisonedCacheOn429 = false;
  try {
    const t0 = performance.now();
    await Promise.all(
      Array.from({ length: 6 }, () => geo.searchPlaces('Via Roma Torino', 45.07, 7.68, 8, { allowRemote: true })),
    );
    wallMs = performance.now() - t0;

    // Test 429 negative cache poisoning
    mode = 'rate_limit';
    const beforeCalls = photonCalls + nominatimCalls;
    await geo.searchPlaces('Corso Vittorio 999', 45.07, 7.68, 8, { allowRemote: true });
    const callsAfterFirst = photonCalls + nominatimCalls;
    await geo.searchPlaces('Corso Vittorio 999', 45.07, 7.68, 8, { allowRemote: true });
    const callsAfterSecond = photonCalls + nominatimCalls;
    poisonedCacheOn429 = callsAfterSecond === callsAfterFirst && callsAfterFirst > beforeCalls;
  } finally {
    globalThis.fetch = origFetch;
  }

  return {
    id: 'geocoding_photon_first',
    name: 'GeocodingService (6 req concorrenti + test 429)',
    category: 'network',
    unit: 'ms',
    meanMs: Number(wallMs.toFixed(3)),
    p50Ms: Number(wallMs.toFixed(3)),
    p95Ms: Number(wallMs.toFixed(3)),
    opsPerSec: wallMs > 0 ? Number((6000 / wallMs).toFixed(1)) : 0,
    extraMetrics: {
      photonCallsOkPhase: photonCalls,
      nominatimCallsOkPhase: nominatimCalls,
      poisonedCacheOn429,
    },
    checks: {
      noNominatimWhenPhotonEnough: nominatimCalls <= 1,
      noPoisonedCacheOn429: !poisonedCacheOn429,
    },
  };
}

async function benchAirportBoardFanout(): Promise<BenchmarkResult> {
  let totalHttpCalls = 0;
  let planespottersCalls = 0;
  const mockFetch = (async (input: string | URL | Request) => {
    totalHttpCalls++;
    const url = String(input);
    if (url.includes('planespotters.net')) {
      planespottersCalls++;
    }
    await new Promise((r) => setTimeout(r, 12));
    if (url.includes('api.adsbdb.com/v0/aircraft/')) {
      return Response.json({
        response: { aircraft: { type: 'A320', manufacturer: 'Airbus', registered_owner: 'ITA Airways', registration: 'EI-DSZ' } },
      });
    }
    if (url.includes('api.adsbdb.com/v0/callsign/')) {
      return Response.json({
        response: {
          flightroute: {
            origin: { iata_code: 'FCO', icao_code: 'LIRF', name: 'Fiumicino', municipality: 'Rome', latitude: 41.8, longitude: 12.24 },
            destination: { iata_code: 'LIN', icao_code: 'LIML', name: 'Linate', municipality: 'Milan', latitude: 45.45, longitude: 9.28 },
          },
        },
      });
    }
    if (url.includes('planespotters.net')) {
      return Response.json({ photos: [{ thumbnail_large: { src: 'https://img.local/a.jpg' } }] });
    }
    return new Response('Not Found', { status: 404 });
  }) as typeof fetch;

  const store = new InMemorySpatialStore(600_000);
  const now = Date.now();
  for (let i = 0; i < 24; i++) {
    store.upsert({
      id: `air:4ca${String(i).padStart(3, '0')}`,
      type: 'aircraft',
      callsign: `ITY${100 + i}`,
      lat: 41.8 + (i % 6) * 0.05,
      lon: 12.24 + Math.floor(i / 6) * 0.05,
      altitude: 1200 + i * 100,
      speed: 140,
      heading: 315,
      updatedAt: now,
    });
  }
  const enrich = new FlightEnrichmentService({ fetchFn: mockFetch, enabled: true });
  const airportSvc = new AirportService(store, enrich);

  const t0 = performance.now();
  await Promise.all([
    airportSvc.getAirportBoard('FCO'),
    airportSvc.getAirportBoard('FCO'),
    airportSvc.getAirportBoard('FCO'),
  ]);
  const wallMs = performance.now() - t0;

  return {
    id: 'airport_board_fanout',
    name: 'AirportService getAirportBoard (3 concorrenti, 24 voli)',
    category: 'network',
    unit: 'calls',
    meanMs: Number(wallMs.toFixed(3)),
    p50Ms: Number(wallMs.toFixed(3)),
    p95Ms: Number(wallMs.toFixed(3)),
    opsPerSec: 0,
    extraMetrics: {
      wallMs: Number(wallMs.toFixed(1)),
      totalHttpCalls,
      planespottersCalls,
    },
    checks: {
      skippedPlanespottersPhotos: planespottersCalls === 0,
    },
  };
}

async function benchTripPlannerTransitOnly(): Promise<BenchmarkResult> {
  const store = new InMemorySpatialStore(600_000);
  let gbfsCalls = 0;
  const fakeRs = {
    queryTransitItineraries: async () => [
      {
        id: 't1',
        modeSummary: 'transit',
        title: 'Linea M1',
        subtitle: 'Porta Nuova → Lingotto',
        totalDurationSec: 900,
        totalDistanceMeters: 5000,
        walkingDistanceMeters: 200,
        transfers: 0,
        departureMs: Date.now() + 120_000,
        arrivalMs: Date.now() + 1_020_000,
        estimatedCostEur: 1.8,
        co2Grams: 120,
        hasLiveData: false,
        tags: [],
        legs: [
          {
            mode: 'transit',
            fromName: 'Porta Nuova',
            toName: 'Lingotto',
            fromLat: 45.062,
            fromLon: 7.678,
            toLat: 45.032,
            toLon: 7.665,
            distanceMeters: 5000,
            durationSec: 900,
            departureMs: Date.now() + 120_000,
            arrivalMs: Date.now() + 1_020_000,
            shape: [[45.062, 7.678], [45.032, 7.665]],
          },
        ],
      },
    ],
  } as unknown as RouteService;
  const fakeGbfs = {
    getMicromobilityInBounds: async () => {
      gbfsCalls++;
      return { total: 0, systems: [], items: [] };
    },
  } as unknown as GbfsService;
  const planner = new TripPlannerService({
    store,
    routeService: fakeRs,
    airportService: { getAirportsInBounds: () => [] } as unknown as AirportService,
    fuelPriceService: { findNearestStation: () => null } as unknown as FuelPriceService,
    gbfsService: fakeGbfs,
    parkingService: { getParkingsInBounds: () => ({ parkings: [] }) } as any,
    allowRemoteOsrm: false,
  });

  const samples: number[] = [];
  let spuriousCount = 0;
  for (let i = 0; i < 20; i++) {
    (planner as any).planCache.clear();
    const t0 = performance.now();
    const res = await planner.planTrip(
      { lat: 45.062, lon: 7.678, name: 'Porta Nuova' },
      { lat: 45.032, lon: 7.665, name: 'Lingotto' },
      { mode: 'transit' },
    );
    samples.push(performance.now() - t0);
    const cached = Array.from((planner as any).planCache.values())[0] as { rawOptions: Array<{ modeSummary: string }> } | undefined;
    spuriousCount = (cached?.rawOptions ?? res.options).filter((o) =>
      ['car', 'bike', 'walk', 'sharing'].includes(o.modeSummary),
    ).length;
  }

  return {
    id: 'trip_planner_transit_only',
    name: 'TripPlannerService (mode=transit, 20 run)',
    category: 'cpu',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      spuriousNonTransitOptions: spuriousCount,
      gbfsCalls,
    },
    checks: {
      noSpuriousOptionsInTransitMode: spuriousCount === 0,
      noGbfsInTransitMode: gbfsCalls === 0,
    },
  };
}

async function benchStabilitySecuritySuite(): Promise<BenchmarkResult> {
  const origFetch = globalThis.fetch;
  const t0 = performance.now();
  const checks: Record<string, boolean> = {};
  const extra: Record<string, number | string | boolean> = {};

  try {
    // 1. GBFS static cache separation + huge bbox guard
    let gbfsStaticCalls = 0;
    let gbfsDynamicCalls = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('gbfs.json') || url.includes('vehicle_types.json') || url.includes('station_information.json')) {
        gbfsStaticCalls++;
      } else {
        gbfsDynamicCalls++;
      }
      if (url.includes('gbfs.json')) {
        return Response.json({
          data: {
            feeds: [
              { name: 'vehicle_types', url: 'https://gbfs.local/vehicle_types.json' },
              { name: 'free_bike_status', url: 'https://gbfs.local/free_bike_status.json' },
              { name: 'station_information', url: 'https://gbfs.local/station_information.json' },
              { name: 'station_status', url: 'https://gbfs.local/station_status.json' },
            ],
          },
        });
      }
      if (url.includes('vehicle_types.json')) return Response.json({ data: { vehicle_types: [] } });
      if (url.includes('free_bike_status.json')) {
        return Response.json({ data: { bikes: [{ bike_id: 'b1', lat: 45.07, lon: 7.68, is_disabled: 1 }] } });
      }
      if (url.includes('station_information.json')) return Response.json({ data: { stations: [] } });
      return Response.json({ data: { stations: [] } });
    }) as typeof fetch;

    const testSys: GbfsSystemConfig = {
      id: 'bench-gbfs',
      name: 'Bench GBFS',
      city: 'Torino',
      brandKey: 'lime',
      vehicleTypes: ['scooter'],
      discoveryUrl: 'https://gbfs.local/gbfs.json',
      centerLat: 45.07,
      centerLon: 7.68,
      radiusKm: 10,
    };
    const gbfs = new GbfsService([testSys]);
    const res1 = await gbfs.getMicromobilityInBounds({ minLat: 45.05, maxLat: 45.09, minLon: 7.65, maxLon: 7.71 });
    // Expire dynamic cache (simulate 65s later)
    const entry = (gbfs as any).cache.get('bench-gbfs');
    if (entry) entry.fetchedAtMs = Date.now() - 65_000;
    const callsBefore2 = gbfsStaticCalls;
    await gbfs.getMicromobilityInBounds({ minLat: 45.05, maxLat: 45.09, minLon: 7.65, maxLon: 7.71 });
    const gbfsStaticOnRefresh = gbfsStaticCalls - callsBefore2;
    const entry2 = (gbfs as any).cache.get('bench-gbfs');
    if (entry2) entry2.fetchedAtMs = Date.now() - 65_000;
    const callsBeforeHuge = gbfsStaticCalls + gbfsDynamicCalls;
    await gbfs.getMicromobilityInBounds({ minLat: 40, maxLat: 50, minLon: 0, maxLon: 15 });
    const hugeBboxFetched = gbfsStaticCalls + gbfsDynamicCalls > callsBeforeHuge;

    extra.gbfsStaticCallsOnRefresh = gbfsStaticOnRefresh;
    extra.gbfsHugeBboxBlocked = !hugeBboxFetched;
    extra.gbfsDisabledNumericFiltered = res1.items.length === 0;
    checks.gbfsStaticCached = gbfsStaticOnRefresh === 0;
    checks.gbfsHugeBboxBlocked = !hugeBboxFetched;
    checks.gbfsNumericBoolFixed = res1.items.length === 0;

    // 2. WebcamService previewCache-before-Windy + SVG XSS block
    let windyCalls = 0;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('api.windy.com')) {
        windyCalls++;
        return Response.json({
          webcamId: 123,
          title: 'Test Windy',
          location: { latitude: 45.07, longitude: 7.68, city: 'Torino', country: 'IT' },
          images: { current: { preview: 'https://cam.local/frame.jpg' } },
        });
      }
      if (url.includes('cam.local/frame.jpg')) {
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        });
      }
      if (url.includes('cam.local/evil.svg')) {
        return new Response('<svg onload="alert(1)"></svg>', {
          status: 200,
          headers: { 'content-type': 'image/svg+xml' },
        });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const origWindyKey = process.env.WINDY_API_KEY;
    process.env.WINDY_API_KEY = 'test-key';
    const webcams = new WebcamService();
    if (origWindyKey === undefined) delete process.env.WINDY_API_KEY;
    else process.env.WINDY_API_KEY = origWindyKey;

    await webcams.getWebcamPreview('windy:123');
    await webcams.getWebcamPreview('windy:123');
    (webcams as any).byId.set('evil:svg', {
      id: 'evil:svg',
      title: 'Evil',
      country: 'IT',
      category: 'Test',
      lat: 45,
      lon: 7,
      previewUrl: 'https://cam.local/evil.svg',
      source: 'italy-public',
      updatedAt: Date.now(),
    });
    const svgRes = await webcams.getWebcamPreview('evil:svg');

    extra.windyApiCallsOn2Previews = windyCalls;
    extra.webcamSvgBlocked = svgRes === null;
    checks.webcamWindyNotCalledOnCacheHit = windyCalls === 1;
    checks.webcamSvgXssBlocked = svgRes === null;

    // 3. AlertsService INGV 204 No Content must not break USGS/GDACS/EONET
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('ingv.it')) return new Response(null, { status: 204 });
      if (url.includes('usgs.gov')) {
        return Response.json({
          features: [{ id: 'u1', properties: { mag: 4.5, place: 'Test Quake', time: Date.now() }, geometry: { coordinates: [12.5, 42.0] } }],
        });
      }
      if (url.includes('gdacs.org')) {
        return Response.json({
          features: [{ properties: { eventid: 'g1', name: 'Test Flood', alertlevel: 'Orange', eventtype: 'FL' }, geometry: { coordinates: [12.6, 42.1] } }],
        });
      }
      if (url.includes('nasa.gov')) {
        return Response.json({
          events: [{ id: 'e1', title: 'Test Volcano', geometry: [{ coordinates: [14.9, 37.7], date: new Date().toISOString() }] }],
        });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const alertsSvc = new AlertsService();
    const alertItems = await alertsSvc.getInBounds({ minLat: 35, maxLat: 48, minLon: 6, maxLon: 19 });
    extra.alertsReturnedWithIngv204 = alertItems.length;
    checks.alertsSurviveIngv204 = alertItems.length === 3;

    // 4. ViaggiatrenoService prefix match exact + LRU cache cap
    const vt = new ViaggiatrenoService({
      fetchFn: (async (input: string | URL | Request) => {
        const url = String(input);
        if (url.includes('cercaNumeroTrenoTrenoAutocomplete')) {
          return new Response(
            [
              '9510 - MILANO|9510-S01700-1700000000',
              '9511 - MILANO|9511-S01701-1700000000',
              '9512 - MILANO|9512-S01702-1700000000',
              '951 - TORINO|951-S00219-1700000000',
            ].join('\n'),
            { status: 200 },
          );
        }
        if (url.includes('andamentoTreno/S00219/951')) {
          return Response.json({
            numeroTreno: '951',
            origine: 'TORINO PORTA NUOVA',
            destinazione: 'ROMA TERMINI',
            fermate: [{ stazione: 'TORINO PORTA NUOVA', programmata: Date.now() }],
          });
        }
        return new Response('', { status: 404 });
      }) as typeof fetch,
    });
    const vtStatus = await vt.getTrainStatusByNumber('951');
    // Populate 450 synthetic entries into cache via internal call check
    for (let i = 0; i < 450; i++) {
      (vt as any).trainStatusCache.set(`k${i}`, { status: null, expiresAt: Date.now() + 60_000 });
    }
    // Trigger one real put if possible
    const cacheSizeAfterInsert = (vt as any).trainStatusCache.size;
    extra.vtExactPrefixMatched = Boolean(vtStatus?.origin?.includes('TORINO'));
    extra.vtHasBoundedCacheHelper = typeof (vt as any).setTrainStatusCache === 'function';
    extra.vtCacheSizeSample = cacheSizeAfterInsert;
    checks.vtExactPrefixMatch = Boolean(vtStatus?.origin?.includes('TORINO'));

    // 5. app.ts guards (Number("") === 0, fuel max clamp, /api/fuel/:id ensureLoaded)
    let fuelEnsureLoadedCalled = 0;
    let lastFuelMax = 0;
    const fakeFuel = {
      getTotalStationsCount: () => 0,
      ensureLoaded: async () => {
        fuelEnsureLoadedCalled++;
      },
      getExtractedAt: () => new Date().toISOString(),
      getStationsInBounds: (_b: BoundingBox, opts: { maxStations?: number }) => {
        lastFuelMax = opts.maxStations ?? 0;
        return { extractedAt: new Date().toISOString(), totalStations: 0, stations: [] };
      },
      getStationById: () => null,
      searchStations: () => [],
      findNearestStation: () => null,
    } as unknown as FuelPriceService;

    const appCtx = await createServerApp({ fuelPriceService: fakeFuel });
    const rEmptyCoords = await appCtx.fastify.inject({
      method: 'GET',
      url: '/api/vehicles/bbox?minLat=&maxLat=&minLon=&maxLon=',
    });
    await appCtx.fastify.inject({
      method: 'GET',
      url: '/api/fuel/bbox?minLat=45&maxLat=46&minLon=7&maxLon=8&max=999999',
    });
    await appCtx.fastify.inject({
      method: 'GET',
      url: '/api/fuel/test-id-123',
    });
    await appCtx.fastify.close();
    appCtx.gateway.stop();
    appCtx.store.stopCleanup();

    extra.emptyCoordStatus = rEmptyCoords.statusCode;
    extra.fuelMaxPassed = lastFuelMax;
    extra.fuelEnsureLoadedCalled = fuelEnsureLoadedCalled;
    checks.appRejectsEmptyCoords = rEmptyCoords.statusCode === 400;
    checks.appClampsFuelMax = lastFuelMax <= 400;
    checks.appFuelByIdEnsuresLoaded = fuelEnsureLoadedCalled >= 2;
  } finally {
    globalThis.fetch = origFetch;
  }

  const wallMs = performance.now() - t0;
  const passed = Object.values(checks).filter(Boolean).length;
  const total = Object.keys(checks).length;
  extra.checksPassed = `${passed}/${total}`;

  return {
    id: 'stability_security_suite',
    name: 'Suite Stabilità, Sicurezza & Geo-Gating (11 controlli)',
    category: 'stability',
    unit: 'checks',
    meanMs: Number(wallMs.toFixed(3)),
    p50Ms: Number(wallMs.toFixed(3)),
    p95Ms: Number(wallMs.toFixed(3)),
    opsPerSec: 0,
    extraMetrics: extra,
    checks,
  };
}

async function main(): Promise<void> {
  const outPath = parseOutArg();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-quickwins-bench-'));
  console.log(`[Benchmark] Avvio suite locale (tmpDir=${tmpDir})...`);

  try {
    const results: BenchmarkResult[] = [];
    const runners: Array<() => Promise<BenchmarkResult>> = [
      () => benchSpatialQueryUrban(),
      () => benchStopsBBoxTwins(),
      () => benchScheduleArrivalsSqlite(tmpDir),
      () => benchScheduleDoubleLoad(tmpDir),
      () => benchSqliteSearchAndServices(tmpDir),
      () => benchGtfsParserHotpaths(),
      () => benchStaticIndexSqliteThrash(tmpDir),
      () => benchStopArrivalsConcurrency(),
      () => benchGeocodingPhotonFirst(),
      () => benchAirportBoardFanout(),
      () => benchTripPlannerTransitOnly(),
      () => benchStabilitySecuritySuite(),
    ];

    for (const run of runners) {
      let res: BenchmarkResult;
      try {
        res = await run();
      } catch (err) {
        console.error('[Benchmark] Runner failed:', err);
        throw err;
      }
      results.push(res);
      const checksSummary = Object.entries(res.checks)
        .map(([k, v]) => `${k}=${v ? 'PASS' : 'FAIL'}`)
        .join(', ');
      console.log(
        `  - ${res.id}: mean=${res.meanMs}ms p95=${res.p95Ms}ms [${checksSummary}]`,
      );
    }

    const payload = {
      generatedAt: new Date().toISOString(),
      nodeVersion: process.version,
      platform: process.platform,
      results,
    };
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), 'utf8');
    console.log(`[Benchmark] Report salvato in ${outPath}`);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // Windows may keep a transient WAL handle open on early throw
    }
  }
}

main().catch((err) => {
  console.error('[Benchmark] Errore:', err);
  process.exit(1);
});
