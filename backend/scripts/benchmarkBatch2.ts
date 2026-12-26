import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import Database from 'better-sqlite3';
import type { TransitFeedConfig } from '../src/config/transitFeeds.js';
import { fetchBufferWithFallback } from '../src/parsers/httpHelper.js';
import { EverydayService } from '../src/services/everydayService.js';
import { FuelPriceService } from '../src/services/fuelPriceService.js';
import { GeocodingService } from '../src/services/geocodingService.js';
import { GtfsDiskCache } from '../src/services/gtfsDiskCache.js';
import { GtfsSqliteStore } from '../src/services/gtfsSqliteStore.js';
import { RouteService } from '../src/services/routeService.js';
import { WebcamService } from '../src/services/webcamService.js';
import { InMemorySpatialStore } from '../src/store/spatialStore.js';
import type {
  CompactGtfsIndex,
  EverydayPoiRecord,
  FuelStationRecord,
  GtfsRouteMeta,
  GtfsStopMeta,
  GtfsTripMeta,
  VehicleRecord,
  VehicleType,
} from '../src/types.js';
import { ClientGateway } from '../src/ws/clientGateway.js';

interface BenchResult {
  id: string;
  name: string;
  category: 'ws' | 'cpu' | 'sqlite' | 'fuel' | 'security';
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
  return {
    meanMs: Number(meanMs.toFixed(3)),
    p50Ms: Number(p50Ms.toFixed(3)),
    p95Ms: Number(p95Ms.toFixed(3)),
    opsPerSec: meanMs > 0 ? Number((1000 / meanMs).toFixed(1)) : 0,
  };
}

function makeRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function seedVehicles(store: InMemorySpatialStore, count: number): void {
  const rng = makeRng(777);
  const now = Date.now();
  const sources = ['torino-gtt', 'milano-atm', 'roma-atac', 'italia-trenitalia', 'europa-flixbus', 'bologna-tper'];
  const types: VehicleType[] = ['bus', 'tram', 'metro', 'train', 'bus', 'aircraft'];
  const batch: VehicleRecord[] = [];
  for (let i = 0; i < count; i++) {
    const src = sources[i % sources.length];
    const type = types[i % types.length];
    batch.push({
      id: `${src}:v${i}`,
      type,
      callsign: `${type === 'train' ? 'REG' : 'L'} ${i % 120}`,
      lat: 41.5 + rng() * 5.0,
      lon: 7.0 + rng() * 6.5,
      altitude: type === 'aircraft' ? 9500 : 0,
      speed: 10 + rng() * 20,
      heading: Math.floor(rng() * 360),
      updatedAt: now,
      meta: {
        source: src,
        routeId: `R${i % 80}`,
        rawRouteId: `R${i % 80}`,
        tripId: `T_${i}`,
        isLongDistance: src === 'europa-flixbus',
      },
    });
  }
  store.upsertBatch(batch);
}

async function benchWsBroadcast150Clients(): Promise<BenchResult> {
  const store = new InMemorySpatialStore(600_000);
  seedVehicles(store, 10_000);

  const server = http.createServer();
  const gw = new ClientGateway(server, store, 60_000);
  let callsPerTick = 0;
  let kbPerTick = 0;
  let samples: number[] = [];
  const ticks = 8;

  try {
    let queryBBoxCalls = 0;
    const origQueryBBox = store.queryBBox.bind(store);
    store.queryBBox = ((...args: Parameters<typeof store.queryBBox>) => {
      queryBBoxCalls++;
      return origQueryBBox(...args);
    }) as typeof store.queryBBox;

    let bytesSent = 0;
    const fakeClients: Array<{ ws: any; session: any }> = [];
    const clientsMap = (gw as any).clients as Map<any, any>;

    for (let i = 0; i < 150; i++) {
      const ws = {
        readyState: 1, // WebSocket.OPEN
        bufferedAmount: 0,
        send: (msg: string) => {
          bytesSent += msg.length;
        },
        close: () => {},
        terminate: () => {},
        ping: () => {},
      };
      const cLat = 42.0 + (i % 10) * 0.4;
      const cLon = 7.5 + Math.floor(i / 10) * 0.35;
      const session = {
        ws,
        bbox: { minLat: cLat - 1.2, maxLat: cLat + 1.2, minLon: cLon - 1.5, maxLon: cLon + 1.5 },
        altitude: 90_000, // regional dot zoom (triggers 3x queryBBox before optimization)
        filters: ['aircraft', 'train', 'bus', 'tram', 'metro', 'ship'] as VehicleType[],
        hasSubscribed: i >= 15, // 15 unsubscribed clients + 135 subscribed regional clients
        clientSupportsDelta: true,
        isAlive: true,
        lastVehiclesById: null,
      };
      clientsMap.set(ws, session);
      fakeClients.push({ ws, session });
    }

    // Initial snapshot warmup
    const initStats = store.getStats();
    for (const { session } of fakeClients) {
      (gw as any).sendSnapshot(session, initStats);
    }

    queryBBoxCalls = 0;
    bytesSent = 0;

    for (let t = 0; t < ticks; t++) {
      // Move 150 vehicles
      const now = Date.now();
      for (let v = 0; v < 150; v++) {
        const id = `torino-gtt:v${v * 6}`;
        const cur = store.get(id);
        if (cur) {
          store.upsert({ ...cur, lat: cur.lat + 0.0005, lon: cur.lon + 0.0005, updatedAt: now });
        }
      }
      const t0 = performance.now();
      const tickStats = store.getStats();
      for (const { session } of fakeClients) {
        (gw as any).sendSnapshot(session, tickStats);
      }
      samples.push(performance.now() - t0);
    }

    callsPerTick = Number((queryBBoxCalls / ticks).toFixed(1));
    kbPerTick = Number((bytesSent / ticks / 1024).toFixed(1));
  } finally {
    gw.stop();
    server.close();
    store.stopCleanup();
  }

  return {
    id: 'ws_broadcast_150_clients',
    name: 'ClientGateway broadcast (150 client, 10k veicoli)',
    category: 'ws',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      clients: 150,
      ticks,
      queryBBoxCallsPerTick: callsPerTick,
      kbSentPerTick: kbPerTick,
    },
    checks: {
      singleQueryBBoxPerRegionalClient: callsPerTick <= 150,
    },
  };
}

async function benchSpatialStatsAndTripLookup(): Promise<BenchResult> {
  const store = new InMemorySpatialStore(600_000);
  try {
    seedVehicles(store, 12_000);

    // 1) getStats() 500 times
    const statsT0 = performance.now();
    let sink = 0;
    for (let i = 0; i < 500; i++) {
      sink += store.getStats().total;
    }
    const statsTotalMs = performance.now() - statsT0;

    // 2) RouteService.getTripStatus live trip lookup (200 calls)
    const feedCfg: TransitFeedConfig = {
      id: 'italia-trenitalia',
      name: 'Trenitalia',
      operator: 'TRENITALIA',
      city: 'Italia',
      defaultType: 'train',
      enabled: true,
      staticGtfsUrl: 'http://localhost:0/ti.zip',
      classify: () => ({ type: 'train', cleanRoute: 'REG' }),
    };
    const rs = new RouteService(store, [feedCfg], {
      diskCache: new GtfsDiskCache({ enabled: false }),
    });
    // Spy on getVehicleRoute to keep test focused on lookup step
    rs.getVehicleRoute = async (vid: string) => ({
      vehicleId: vid,
      previousStops: [],
      upcomingStops: [],
      allStops: [],
      shape: [],
      trail: [],
      source: 'gtfs',
    });

    const lookupSamples: number[] = [];
    let found = 0;
    for (let i = 0; i < 200; i++) {
      // italia-trenitalia vehicles are i % 6 === 3
      const idx = i * 6 + 3;
      const t0 = performance.now();
      const res = await rs.getTripStatus('italia-trenitalia', `T_${idx}`);
      lookupSamples.push(performance.now() - t0);
      if (res) found++;
    }

    const ls = stats(lookupSamples);
    return {
      id: 'spatial_stats_and_trip_lookup',
      name: 'SpatialStore getStats (500×) + getTripStatus (200×)',
      category: 'cpu',
      unit: 'ms',
      meanMs: Number((statsTotalMs / 5 + ls.meanMs * 100).toFixed(3)),
      p50Ms: Number((statsTotalMs / 5 + ls.p50Ms * 100).toFixed(3)),
      p95Ms: Number((statsTotalMs / 5 + ls.p95Ms * 100).toFixed(3)),
      opsPerSec: ls.opsPerSec,
      extraMetrics: {
        stats500CallsTotalMs: Number(statsTotalMs.toFixed(2)),
        tripLookupMeanMs: ls.meanMs,
        tripLookupP95Ms: ls.p95Ms,
        hasFindByTripId: typeof (store as any).findByTripId === 'function',
        foundCount: found,
        sink,
      },
      checks: {
        hasO1TripIndex: typeof (store as any).findByTripId === 'function',
        allTripsFound: found === 200,
      },
    };
  } finally {
    store.stopCleanup();
  }
}

async function benchRouteLineTimetableSqlite(tmpDir: string): Promise<BenchResult> {
  const feedId = 'bench-tt';
  const url = 'https://bench.local/tt.zip';
  const sqlite = new GtfsSqliteStore({ enabled: true, cacheDir: tmpDir });

  const stops = new Map<string, GtfsStopMeta>();
  for (let i = 0; i < 20; i++) {
    stops.set(`S_${i}`, { name: `Fermata ${i}`, lat: 45.05 + i * 0.002, lon: 7.66 + i * 0.002, locationType: 0 });
  }
  const routes = new Map<string, GtfsRouteMeta>();
  for (let r = 0; r < 80; r++) {
    routes.set(`R_${r}`, { shortName: r === 7 ? 'L_TARGET' : `L${r}`, longName: `Linea ${r}`, routeType: 3 });
  }
  const trips = new Map<string, GtfsTripMeta>();
  for (let t = 0; t < 15_000; t++) {
    const rIdx = t < 80 ? 7 : t % 80;
    trips.set(`T_${t}`, {
      routeId: `R_${rIdx}`,
      serviceId: 'SVC_DAILY',
      headsign: `Cap ${t % 2}`,
      directionId: t % 2,
      shapeId: '',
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
    shapes: new Map(),
    routeFallbackTrips: new Map(),
    agencyTimezone: 'Europe/Rome',
    calendar,
    hasMetroRoutes: false,
    createdAt: Date.now(),
  };
  await sqlite.saveCompactIndex(feedId, url, idx, { forceResetStopTimes: true });
  sqlite.closeAll();

  // Populate real v2 stop_times schema for R_7 (L_TARGET) trips so getLineTimetable stays
  // 100% on SQLite with zero DNS/HTTP fallback to https://bench.local/tt.zip.
  const dbPath = (sqlite as any).dbPath((sqlite as any).getStorageKey(feedId, url)) as string;
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS st_patterns (pattern_id INTEGER PRIMARY KEY, stop_rids BLOB NOT NULL, seqs BLOB NOT NULL, deltas BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS st_pattern_stops (stop_rid INTEGER NOT NULL, pattern_id INTEGER NOT NULL, stop_idx INTEGER NOT NULL, delta_sec INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (stop_rid, pattern_id, stop_idx)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS st_trip_patterns (trip_rid INTEGER PRIMARY KEY, pattern_id INTEGER NOT NULL, start_sec INTEGER NOT NULL, end_sec INTEGER NOT NULL);
    `);
    const stopRows = db.prepare('SELECT rowid AS rid FROM stops ORDER BY rowid').all() as Array<{ rid: number }>;
    const stopRids = new Int32Array(stopRows.map((s) => s.rid));
    const seqs = new Int32Array(stopRows.map((_, i) => i + 1));
    const deltas = new Int32Array(stopRows.map((_, i) => i * 120));
    const revStopRids = new Int32Array([...stopRows].reverse().map((s) => s.rid));
    const insPat = db.prepare('INSERT OR REPLACE INTO st_patterns (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)');
    const insPatStop = db.prepare('INSERT OR REPLACE INTO st_pattern_stops (stop_rid, pattern_id, stop_idx, delta_sec, seq) VALUES (?, ?, ?, ?, ?)');
    insPat.run(1, Buffer.from(stopRids.buffer), Buffer.from(seqs.buffer), Buffer.from(deltas.buffer));
    insPat.run(2, Buffer.from(revStopRids.buffer), Buffer.from(seqs.buffer), Buffer.from(deltas.buffer));
    for (let j = 0; j < stopRows.length; j++) {
      insPatStop.run(stopRids[j], 1, j, deltas[j], seqs[j]);
      insPatStop.run(revStopRids[j], 2, j, deltas[j], seqs[j]);
    }
    const r7Trips = db.prepare("SELECT rowid AS rid, direction_id FROM trips WHERE route_id = 'R_7'").all() as Array<{ rid: number; direction_id: number }>;
    const insTp = db.prepare('INSERT OR REPLACE INTO st_trip_patterns (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      r7Trips.forEach((tr, i) => {
        const startSec = 21_600 + i * 300;
        const endSec = startSec + (stopRows.length - 1) * 120;
        insTp.run(tr.rid, tr.direction_id === 1 ? 2 : 1, startSec, endSec);
      });
    })();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesSchemaVersion', '2')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1')").run();
  } finally {
    db.close();
  }

  const store = new InMemorySpatialStore(600_000);
  try {
    seedVehicles(store, 10_000);

    const feedCfg: TransitFeedConfig = {
      id: feedId,
      name: 'Bench TT',
      operator: 'BENCH',
      city: 'Torino',
      defaultType: 'bus',
      enabled: true,
      staticGtfsUrl: url,
      classify: (_r, sn) => ({ type: 'bus', cleanRoute: sn }),
    };
    const rs = new RouteService(store, [feedCfg], {
      diskCache: new GtfsDiskCache({ enabled: false }),
    });
    (rs as any).sqliteStore = sqlite;

    // Isolated v1-style baseline reference: full idx.trips scan + full-world queryBBox(90_000)
    const targetRoutes = new Set(['R_7']);
    const v1Samples: number[] = [];
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      const matchedVehicles = store.queryBBox({ minLat: -90, maxLat: 90, minLon: -180, maxLon: 180 }, 90_000);
      let matchedTrips = 0;
      for (const [, tMeta] of idx.trips) {
        if (targetRoutes.has(tMeta.routeId)) matchedTrips++;
      }
      if (matchedVehicles.length < 0 || matchedTrips < 0) throw new Error('unreachable');
      v1Samples.push(performance.now() - t0);
    }
    const v1Stats = stats(v1Samples);

    // Warmup v2 indexed path
    await rs.getLineTimetable(feedId, 'L_TARGET');

    const samples: number[] = [];
    let lastTripsReturned = 0;
    for (let i = 0; i < 15; i++) {
      const t0 = performance.now();
      const tt = await rs.getLineTimetable(feedId, 'L_TARGET');
      samples.push(performance.now() - t0);
      lastTripsReturned = (tt?.directions ?? []).reduce((acc, d) => acc + d.trips.length, 0);
    }

    return {
      id: 'route_line_timetable_sqlite',
      name: 'RouteService getLineTimetable (15k trips SQLite + 10k veicoli)',
      category: 'sqlite',
      unit: 'ms',
      ...stats(samples),
      extraMetrics: {
        totalTripsInDb: 15_000,
        vehiclesInStore: 10_000,
        tripsReturned: lastTripsReturned,
        v1FullScanMeanMs: v1Stats.meanMs,
        v1FullScanP95Ms: v1Stats.p95Ms,
        hasIndexedTripsByRoute: typeof (sqlite as any).getTripsByRouteIds === 'function',
      },
      checks: {
        indexedRouteQuery: typeof (sqlite as any).getTripsByRouteIds === 'function',
      },
    };
  } finally {
    sqlite.closeAll();
    store.stopCleanup();
  }
}

async function benchSqliteBatchStopTimes(tmpDir: string): Promise<BenchResult> {
  const feedId = 'bench-batch-st';
  const url = 'https://bench.local/batch-st.zip';
  const sqlite = new GtfsSqliteStore({ enabled: true, cacheDir: tmpDir });

  const stops = new Map<string, GtfsStopMeta>();
  for (let i = 0; i < 40; i++) {
    stops.set(`BS_${i}`, { name: `Stop ${i}`, lat: 45 + i * 0.001, lon: 7.6 + i * 0.001 });
  }
  const routes = new Map<string, GtfsRouteMeta>([['R1', { shortName: '1', longName: 'Linea 1', routeType: 3 }]]);
  const trips = new Map<string, GtfsTripMeta>();
  for (let t = 0; t < 200; t++) {
    trips.set(`BT_${t}`, { routeId: 'R1', serviceId: 'SVC', headsign: 'Dir', directionId: 0, shapeId: '' });
  }
  await sqlite.saveCompactIndex(feedId, url, {
    stops,
    trips,
    routes,
    shapes: new Map(),
    routeFallbackTrips: new Map(),
    hasMetroRoutes: false,
    createdAt: Date.now(),
  }, { forceResetStopTimes: true });

  const dbPath = (sqlite as any).dbPath((sqlite as any).getStorageKey(feedId, url)) as string;
  const db = new Database(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS st_patterns (pattern_id INTEGER PRIMARY KEY, stop_rids BLOB NOT NULL, seqs BLOB NOT NULL, deltas BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS st_pattern_stops (stop_rid INTEGER NOT NULL, pattern_id INTEGER NOT NULL, stop_idx INTEGER NOT NULL, delta_sec INTEGER NOT NULL, seq INTEGER NOT NULL, PRIMARY KEY (stop_rid, pattern_id, stop_idx)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS st_trip_patterns (trip_rid INTEGER PRIMARY KEY, pattern_id INTEGER NOT NULL, start_sec INTEGER NOT NULL, end_sec INTEGER NOT NULL);
    `);
    const stopRows = db.prepare('SELECT rowid AS rid FROM stops ORDER BY rowid LIMIT 25').all() as Array<{ rid: number }>;
    const stopRids = new Int32Array(stopRows.map((s) => s.rid));
    const seqs = new Int32Array(stopRows.map((_, i) => i + 1));
    const deltas = new Int32Array(stopRows.map((_, i) => i * 120));
    for (let p = 1; p <= 8; p++) {
      db.prepare('INSERT OR REPLACE INTO st_patterns (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)').run(
        p,
        Buffer.from(stopRids.buffer),
        Buffer.from(seqs.buffer),
        Buffer.from(deltas.buffer),
      );
    }
    const tripRows = db.prepare('SELECT rowid AS rid FROM trips ORDER BY rowid').all() as Array<{ rid: number }>;
    const insTp = db.prepare('INSERT OR REPLACE INTO st_trip_patterns (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)');
    db.transaction(() => {
      tripRows.forEach((tr, i) => insTp.run(tr.rid, (i % 8) + 1, 21_600 + i * 60, 24_600 + i * 60));
    })();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesSchemaVersion', '2')").run();
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1')").run();
  } finally {
    db.close();
  }
  sqlite.closeAll();

  const tripIds = new Set(Array.from({ length: 200 }, (_, i) => `BT_${i}`));
  // Warmup
  sqlite.getBatchTripStopTimes(feedId, tripIds);

  const samples: number[] = [];
  let lastSize = 0;
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    const res = sqlite.getBatchTripStopTimes(feedId, tripIds);
    samples.push(performance.now() - t0);
    lastSize = res?.size ?? 0;
  }

  sqlite.closeAll();

  // Test compactV1FileToV2 streaming sanity on a tiny v1 DB
  const v1Dir = path.join(tmpDir, 'v1test');
  fs.mkdirSync(v1Dir, { recursive: true });
  const v1Url = 'https://bench.local/v1.zip';
  await sqlite.saveCompactIndex('v1-feed', v1Url, {
    stops: new Map([
      ['A', { name: 'A', lat: 45, lon: 7.6 }],
      ['B', { name: 'B', lat: 45.01, lon: 7.61 }],
    ]),
    trips: new Map(Array.from({ length: 200 }, (_, i) => [`VT_${i}`, { routeId: 'R1', headsign: 'H', directionId: 0, shapeId: '' }])),
    routes: new Map([['R1', { shortName: '1', longName: 'L1', routeType: 3 }]]),
    shapes: new Map(),
    routeFallbackTrips: new Map(),
    hasMetroRoutes: false,
    createdAt: Date.now(),
  }, { forceResetStopTimes: true });
  const v1Path = (sqlite as any).dbPath((sqlite as any).getStorageKey('v1-feed', v1Url)) as string;
  const v1Raw = new Database(v1Path);
  v1Raw.exec('CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, seq INTEGER NOT NULL, arrival_sec INTEGER);');
  const insSt = v1Raw.prepare('INSERT INTO stop_times VALUES (?, ?, ?, ?)');
  v1Raw.transaction(() => {
    for (let i = 0; i < 200; i++) {
      insSt.run(`VT_${i}`, 'A', 1, 30_000 + i * 60);
      insSt.run(`VT_${i}`, 'B', 2, 30_300 + i * 60);
    }
  })();
  v1Raw.close();
  sqlite.closeAll();
  const compactRes = sqlite.compactV1FileToV2(v1Path);
  sqlite.closeAll();

  return {
    id: 'sqlite_batch_stop_times',
    name: 'GtfsSqliteStore getBatchTripStopTimes (200 trip × 25 stop)',
    category: 'sqlite',
    unit: 'ms',
    ...stats(samples),
    extraMetrics: {
      tripsQueried: 200,
      tripsReturned: lastSize,
      v1CompactedTrips: compactRes.trips,
      v1CompactedPatterns: compactRes.patterns,
    },
    checks: {
      all200TripsReturned: lastSize === 200,
      compactV1Ok: compactRes.trips === 200 && compactRes.patterns === 1,
    },
  };
}

async function benchFuelSqliteBboxAndSearch(tmpDir: string): Promise<BenchResult> {
  const fuel = new FuelPriceService({ enabled: true, cacheDir: tmpDir } as any);
  const rng = makeRng(303);
  const brands = ['Eni', 'Q8', 'IP', 'Tamoil', 'Esso', 'Conad'];
  const stations: FuelStationRecord[] = [];
  for (let i = 0; i < 10_000; i++) {
    // First 200 Eni stations are intentionally in Sicily/South so old LIMIT 120 misses Torino Eni!
    const isEarlySouthEni = i < 200;
    const isTorino = i >= 9_900 && i < 9_950;
    const lat = isEarlySouthEni
      ? 37.5 + rng() * 1.5
      : isTorino
        ? 45.05 + rng() * 0.05
        : i < 4_200
          ? 44.5 + rng() * 1.6
          : 38.0 + rng() * 8.0;
    const lon = isEarlySouthEni
      ? 13.5 + rng() * 2.0
      : isTorino
        ? 7.65 + rng() * 0.08
        : i < 4_200
          ? 7.0 + rng() * 5.0
          : 8.5 + rng() * 8.0;
    const brand = isEarlySouthEni || isTorino ? 'Eni' : brands[i % brands.length];
    stations.push({
      id: `FS_${i}`,
      operator: brand,
      brand,
      stationType: 'Stradale',
      name: `${brand} Stazione ${i}`,
      address: `Via Test ${i}`,
      city: isTorino ? 'Torino' : isEarlySouthEni ? 'Palermo' : 'Milano',
      province: isTorino ? 'TO' : isEarlySouthEni ? 'PA' : 'MI',
      lat,
      lon,
      prices: [
        { fuel: 'Benzina', price: 1.75 + rng() * 0.2, isSelf: true },
        { fuel: 'Gasolio', price: 1.65 + rng() * 0.2, isSelf: i % 3 !== 0 },
        { fuel: 'GPL', price: 0.68 + rng() * 0.1, isSelf: false },
        { fuel: 'Metano', price: 1.35 + rng() * 0.15, isSelf: false },
      ],
    });
  }
  (fuel as any).dbPath = path.join(tmpDir, 'fuel-bench.sqlite');
  (fuel as any).useSqlite = true;
  (fuel as any).writeStationsToSqlite(stations, '2026-12-26');

  const nordBbox = { minLat: 44.5, maxLat: 46.2, minLon: 7.0, maxLon: 10.5 };
  // Warmup
  fuel.getStationsInBounds(nordBbox, { maxStations: 100, fuelType: 'gasolio', selfOnly: true });
  fuel.searchStations('Eni', 45.07, 7.68, 8);

  const bboxSamples: number[] = [];
  for (let i = 0; i < 30; i++) {
    const t0 = performance.now();
    fuel.getStationsInBounds(nordBbox, { maxStations: 100, fuelType: 'gasolio', selfOnly: true });
    bboxSamples.push(performance.now() - t0);
  }

  const searchSamples: number[] = [];
  let torinoHits = 0;
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    const hits = fuel.searchStations('Eni', 45.07, 7.68, 8);
    searchSamples.push(performance.now() - t0);
    if (i === 0) torinoHits = hits.filter((h) => h.city === 'Torino').length;
  }

  const hasFuelFlags = Boolean((fuel as any).dbHasFuelFlags);
  const hasFts = Boolean((fuel as any).dbHasFts);
  (fuel as any).closeDb?.();
  const bs = stats(bboxSamples);
  const ss = stats(searchSamples);

  return {
    id: 'fuel_sqlite_bbox_and_search',
    name: 'FuelPriceService (10k stazioni: R-Tree bbox + search FTS)',
    category: 'fuel',
    unit: 'ms',
    meanMs: Number((bs.meanMs + ss.meanMs).toFixed(3)),
    p50Ms: Number((bs.p50Ms + ss.p50Ms).toFixed(3)),
    p95Ms: Number((bs.p95Ms + ss.p95Ms).toFixed(3)),
    opsPerSec: bs.meanMs + ss.meanMs > 0 ? Number((1000 / (bs.meanMs + ss.meanMs)).toFixed(1)) : 0,
    extraMetrics: {
      bboxMeanMs: bs.meanMs,
      bboxP95Ms: bs.p95Ms,
      searchMeanMs: ss.meanMs,
      searchP95Ms: ss.p95Ms,
      torinoEniInTop8: torinoHits,
      dbHasFuelFlags: hasFuelFlags,
      dbHasFts: hasFts,
    },
    checks: {
      torinoEniFoundNearUser: torinoHits >= 4,
    },
  };
}

async function benchEverydayEtagSsrfSuite(): Promise<BenchResult> {
  const origFetch = globalThis.fetch;
  const checks: Record<string, boolean> = {};
  const extra: Record<string, number | string | boolean> = {};

  try {
    // 1. EverydayService counts consistency & perLayerCap
    const evSvc = new EverydayService();
    const makeItems = (layer: EverydayPoiRecord['layer']) =>
      Array.from({ length: 100 }, (_, i) => ({
        id: `${layer}:${i}`,
        layer,
        category: layer,
        title: `${layer} ${i}`,
        lat: 45.06 + i * 0.0005,
        lon: 7.67 + i * 0.0005,
        source: 'mock',
        status: 'ok' as const,
      }));
    (evSvc.ev as any).getInBounds = async (_b: any, cap: number) => makeItems('ev').slice(0, cap);
    (evSvc.airWeather as any).getInBounds = async (_b: any, cap: number) => makeItems('air').slice(0, cap);
    (evSvc.trafficZtl as any).getInBounds = async (_b: any, cap: number) => ({ items: makeItems('traffic').slice(0, cap), ztlZones: [] });
    (evSvc.locker as any).getInBounds = async (_b: any, cap: number) => makeItems('locker').slice(0, cap);
    (evSvc.alerts as any).getInBounds = async (_b: any, cap: number) => makeItems('alerts').slice(0, cap);
    (evSvc.essentials as any).getInBounds = async (_b: any, _s: any, cap: number) => makeItems('essentials').slice(0, cap);

    const evRes = await evSvc.getInBounds(
      { minLat: 45.0, maxLat: 45.15, minLon: 7.6, maxLon: 7.8 },
      ['ev', 'air', 'traffic', 'locker', 'alerts', 'essentials'],
      { maxTotal: 90 },
    );
    const countsSum = Object.values(evRes.counts).reduce((a, b) => a + (b ?? 0), 0);
    extra.everydayTotal = evRes.total;
    extra.everydayCountsSum = countsSum;
    checks.everydayCountsMatchTotal = countsSum === evRes.total;

    // 2. httpHelper ETag / 304 conditional GET
    const payload = new Uint8Array(200 * 1024).fill(7);
    let sentIfNoneMatch = false;
    let httpCalls = 0;
    let totalBytes = 0;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      httpCalls++;
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['If-None-Match'] === '"v1"') {
        sentIfNoneMatch = true;
        return new Response(null, { status: 304 });
      }
      totalBytes += payload.byteLength;
      return new Response(payload, { status: 200, headers: { ETag: '"v1"' } });
    }) as typeof fetch;
    const testFeed: TransitFeedConfig = {
      id: 'bench-etag',
      name: 'Bench ETag',
      operator: 'B',
      city: 'TO',
      defaultType: 'bus',
      enabled: true,
      url: 'https://etag-bench.local/vp.pb',
      classify: () => ({ type: 'bus', cleanRoute: '1' }),
    };
    const r1 = await fetchBufferWithFallback(testFeed);
    const r2 = await fetchBufferWithFallback(testFeed);
    extra.etagCalls = httpCalls;
    extra.etagSentIfNoneMatch = sentIfNoneMatch;
    extra.etagSecondByteLength = r2.buffer.byteLength;
    checks.httpEtag304Reused = sentIfNoneMatch && r1.buffer.byteLength === payload.byteLength && r2.buffer.byteLength === payload.byteLength && totalBytes === payload.byteLength;

    // 3. WebcamService SSRF guard
    let ssrfFetchAttempted = false;
    globalThis.fetch = (async () => {
      ssrfFetchAttempted = true;
      return new Response(new Uint8Array([0xff, 0xd8, 0xff]), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    }) as typeof fetch;
    const wc = new WebcamService();
    (wc as any).byId.set('ssrf:meta', {
      id: 'ssrf:meta',
      title: 'Meta',
      country: 'IT',
      category: 'Test',
      lat: 45,
      lon: 7,
      previewUrl: 'http://169.254.169.254/latest/meta-data/',
      source: 'italy-public',
      updatedAt: Date.now(),
    });
    const wcRes = await wc.getWebcamPreview('ssrf:meta');
    extra.ssrfBlocked = wcRes === null && !ssrfFetchAttempted;
    checks.webcamSsrfBlocked = wcRes === null && !ssrfFetchAttempted;

    // 4. GeocodingService.searchLiveVehicles (30 calls on 12k vehicles)
    const store = new InMemorySpatialStore(600_000);
    let gs: { meanMs: number; p50Ms: number; p95Ms: number; opsPerSec: number };
    try {
      seedVehicles(store, 12_000);
      const geo = new GeocodingService();
      const gSamples: number[] = [];
      for (let i = 0; i < 30; i++) {
        const t0 = performance.now();
        geo.searchLiveVehicles(store, `REG ${i % 20}`, 45.07, 7.68, 8);
        gSamples.push(performance.now() - t0);
      }
      gs = stats(gSamples);
    } finally {
      store.stopCleanup();
    }
    extra.searchLiveVehiclesMeanMs = gs.meanMs;
    extra.searchLiveVehiclesP95Ms = gs.p95Ms;

    const passed = Object.values(checks).filter(Boolean).length;
    extra.checksPassed = `${passed}/${Object.keys(checks).length}`;

    return {
      id: 'everyday_etag_ssrf_suite',
      name: 'Everyday + ETag 304 + SSRF + searchLiveVehicles',
      category: 'security',
      unit: 'ms',
      meanMs: gs.meanMs,
      p50Ms: gs.p50Ms,
      p95Ms: gs.p95Ms,
      opsPerSec: gs.opsPerSec,
      extraMetrics: extra,
      checks,
    };
  } finally {
    globalThis.fetch = origFetch;
  }
}

async function main(): Promise<void> {
  const idx = process.argv.indexOf('--out');
  const outPath = idx >= 0 && process.argv[idx + 1]
    ? path.resolve(process.argv[idx + 1])
    : path.resolve(os.tmpdir(), 'b2-bench.json');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lt-b2-bench-'));
  console.log(`[Batch2 Bench] Avvio suite locale (tmpDir=${tmpDir})...`);

  try {
    const runners = [
      () => benchWsBroadcast150Clients(),
      () => benchSpatialStatsAndTripLookup(),
      () => benchRouteLineTimetableSqlite(tmpDir),
      () => benchSqliteBatchStopTimes(tmpDir),
      () => benchFuelSqliteBboxAndSearch(tmpDir),
      () => benchEverydayEtagSsrfSuite(),
    ];
    const results: BenchResult[] = [];
    for (const r of runners) {
      const res = await r();
      results.push(res);
      const cSum = Object.entries(res.checks)
        .map(([k, v]) => `${k}=${v ? 'PASS' : 'FAIL'}`)
        .join(', ');
      console.log(`  - ${res.id}: mean=${res.meanMs}ms p95=${res.p95Ms}ms [${cSum}]`);
    }
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(
      outPath,
      JSON.stringify({ generatedAt: new Date().toISOString(), nodeVersion: process.version, platform: process.platform, results }, null, 2),
      'utf8',
    );
    console.log(`[Batch2 Bench] Report salvato in ${outPath}`);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore transient Windows handle
    }
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('[Batch2 Bench] Errore:', err);
  process.exit(1);
});
