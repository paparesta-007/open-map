import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SQLITE_MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_GTFS_CACHE_DIR = path.resolve(SQLITE_MODULE_DIR, '../../.cache/gtfs');
import type {
  CompactGtfsIndex,
  GtfsCalendarDateEntry,
  GtfsCalendarEntry,
  GtfsRouteMeta,
  GtfsStopMeta,
  GtfsTripMeta,
} from '../utils/gtfsParser.js';
import { buildCompactGtfsIndex, parseCsvLine } from '../utils/gtfsParser.js';
import { fetchSelectiveZipEntries, streamZipEntryLines } from '../utils/zipSelectiveExtractor.js';

const require = createRequire(import.meta.url);
const IS_BUN = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

interface SqliteStmt {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
  iterate?(...params: unknown[]): IterableIterator<unknown>;
  run(...params: unknown[]): unknown;
}

interface SqliteDb {
  exec(sql: string): unknown;
  prepare(sql: string): SqliteStmt;
  transaction<T extends (...args: never[]) => unknown>(fn: T): T;
  close(): void;
}

type SqliteCtor = new (
  filename: string,
  options?: { readonly?: boolean; fileMustExist?: boolean; create?: boolean },
) => SqliteDb;

let cachedSqliteCtor: SqliteCtor | null = null;

function getSqliteConstructor(): SqliteCtor {
  if (cachedSqliteCtor) return cachedSqliteCtor;
  if (IS_BUN) {
    // Native built-in Bun SQLite (zero node-gyp overhead)
    const bunSqlite = require('bun:sqlite') as { Database: SqliteCtor };
    cachedSqliteCtor = bunSqlite.Database;
  } else {
    const BetterSqlite3 = require('better-sqlite3') as SqliteCtor;
    cachedSqliteCtor = BetterSqlite3;
  }
  return cachedSqliteCtor;
}

function openSqliteDatabase(filePath: string, readonly = false): SqliteDb {
  const Ctor = getSqliteConstructor();
  if (IS_BUN) {
    return new Ctor(filePath, readonly ? { readonly: true } : { create: true });
  }
  return new Ctor(filePath, readonly ? { readonly: true, fileMustExist: true } : undefined);
}

const MISSING_SEC_SENTINEL = -2147483648;

interface OpenDbEntry {
  db: SqliteDb;
  readonly: boolean;
  hasRtree: boolean;
  hasFts: boolean;
  hasStopModes: boolean;
  stopTimesReady: boolean;
  needsStopTimesHeal: boolean;
  stopTimesVersion: 1 | 2;
  stmts: Map<string, SqliteStmt>;
}

export interface SqliteWindowTrip {
  tripId: string;
  routeId: string;
  headsign: string;
  directionId: number;
  shapeId: string;
  startSec: number;
  endSec: number;
  stopIds: string[];
  stopSecs: Int32Array;
  stopsMeta: Array<{ code?: string; name: string; lat: number; lon: number } | undefined>;
}

export interface SqliteStopRow {
  stopId: string;
  meta: GtfsStopMeta;
  isMetro: boolean;
  routeTypes?: number[];
  bm25Rank?: number;
}

export interface SqliteTripContext {
  tripId?: string;
  tripMeta?: GtfsTripMeta;
  matchedExactTrip: boolean;
  routeMeta?: GtfsRouteMeta;
  shape: Array<[number, number]>;
  agencyTimezone: string;
}

export interface SqliteStopTimeRow {
  stopId: string;
  sequence: number;
  arrivalSec?: number;
}

export interface SqliteStopArrivalRow {
  sec: number;
  sequence?: number;
}

export interface SqliteWindowStopDeparture {
  stopId: string;
  tripId: string;
  sec: number;
  seq?: number;
  routeId: string;
  serviceId?: string;
  headsign: string;
  shapeId: string;
  shortName: string;
  longName: string;
  routeType?: number;
}

export function toAlignedInt32Array(buf: Buffer | Uint8Array): Int32Array {
  const len = Math.floor(buf.byteLength / 4);
  if (buf.byteOffset % 4 === 0) {
    return new Int32Array(buf.buffer, buf.byteOffset, len);
  }
  const copy = new Uint8Array(len * 4);
  copy.set(buf.subarray(0, len * 4));
  return new Int32Array(copy.buffer);
}

export function toAlignedFloat32Array(buf: Buffer | Uint8Array): Float32Array {
  const len = Math.floor(buf.byteLength / 4);
  if (buf.byteOffset % 4 === 0) {
    return new Float32Array(buf.buffer, buf.byteOffset, len);
  }
  const copy = new Uint8Array(len * 4);
  copy.set(buf.subarray(0, len * 4));
  return new Float32Array(copy.buffer);
}

function parseGtfsClockToSec(raw: string): number | undefined {
  const parts = raw.trim().split(':');
  if (parts.length !== 3) return undefined;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  const s = Number(parts[2]);
  if (!Number.isFinite(h) || !Number.isFinite(m) || !Number.isFinite(s)) return undefined;
  return h * 3600 + m * 60 + s;
}

function hashUrlKey(url: string): string {
  return `url_${crypto.createHash('sha256').update(url.trim()).digest('hex').slice(0, 16)}`;
}

export class GtfsSqliteStore {
  readonly enabled: boolean;
  readonly runtimeDriver: 'bun:sqlite' | 'better-sqlite3' = IS_BUN ? 'bun:sqlite' : 'better-sqlite3';
  private readonly cacheDir: string;
  private readonly maxOpenDbs: number;
  private readonly openDbs = new Map<string, OpenDbEntry>();
  private readonly feedToStorageKey = new Map<string, string>();
  private readonly urlKeyCache = new Map<string, string>();
  private readonly existingDbCache = new Map<string, boolean>();
  private readonly inFlightStopTimes = new Map<string, Promise<boolean>>();

  constructor(options?: { cacheDir?: string; enabled?: boolean; maxOpenDbs?: number }) {
    this.enabled =
      options?.enabled ??
      (process.env.GTFS_SQLITE_ENABLED !== 'false' &&
        process.env.GTFS_DISK_CACHE !== 'false' &&
        !process.env.VITEST);
    const defaultDir = DEFAULT_GTFS_CACHE_DIR;
    this.cacheDir = path.resolve(options?.cacheDir ?? (process.env.GTFS_CACHE_DIR || defaultDir));
    this.maxOpenDbs = Math.max(2, options?.maxOpenDbs ?? 48);
  }

  private getStorageKey(feedId: string, url?: string): string {
    if (url) {
      let k = this.urlKeyCache.get(url);
      if (!k) {
        k = hashUrlKey(url);
        this.urlKeyCache.set(url, k);
      }
      this.feedToStorageKey.set(feedId, k);
      return k;
    }
    return this.feedToStorageKey.get(feedId) ?? feedId.replace(/[^a-zA-Z0-9._-]+/g, '_');
  }

  private checkV2Integrity(db: SqliteDb): boolean {
    try {
      const verRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopTimesSchemaVersion'")
        .get() as { value?: string } | undefined;
      if (verRow?.value !== '2') return true;
      const completeRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopTimesComplete'")
        .get() as { value?: string } | undefined;
      if (completeRow?.value === '1') return true;
      const tripCount = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM trips').get() as { c?: number } | undefined)?.c ?? 0,
      );
      if (tripCount <= 200) return true;
      const tripPatCount = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM st_trip_patterns').get() as { c?: number } | undefined)?.c ?? 0,
      );
      const patCount = Number(
        (db.prepare('SELECT COUNT(*) AS c FROM st_patterns').get() as { c?: number } | undefined)?.c ?? 0,
      );
      return tripPatCount >= tripCount * 0.75 && patCount <= tripPatCount * 1.1;
    } catch {
      return false;
    }
  }

  private dbPath(storageKey: string): string {
    return path.join(this.cacheDir, storageKey, 'gtfs.sqlite');
  }

  hasDatabase(feedId: string, url?: string): boolean {
    if (!this.enabled) return false;
    const key = this.getStorageKey(feedId, url);
    const cached = this.existingDbCache.get(key);
    if (cached === true) return true;
    if (fs.existsSync(this.dbPath(key))) {
      this.existingDbCache.set(key, true);
      return true;
    }
    const fallbackKey = feedId.replace(/[^a-zA-Z0-9._-]+/g, '_');
    if (fallbackKey !== key) {
      const fbCached = this.existingDbCache.get(fallbackKey);
      if (fbCached === true || fs.existsSync(this.dbPath(fallbackKey))) {
        this.existingDbCache.set(fallbackKey, true);
        this.feedToStorageKey.set(feedId, fallbackKey);
        return true;
      }
    }
    return false;
  }

  private getEntry(feedId: string, url?: string, needWrite = false): OpenDbEntry | null {
    if (!this.enabled) return null;
    const key = this.getStorageKey(feedId, url);
    const existing = this.openDbs.get(key);
    if (existing) {
      if (!needWrite || !existing.readonly) {
        this.openDbs.delete(key);
        this.openDbs.set(key, existing);
        return existing;
      }
      this.openDbs.delete(key);
      try {
        existing.db.close();
      } catch {
        // ignore close error
      }
    }

    const filePath = this.dbPath(key);
    if (!fs.existsSync(filePath)) return null;

    const inspectFlags = (db: SqliteDb) => {
      let hasRtree = false;
      try {
        const r = db
          .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stops_rtree'")
          .get();
        hasRtree = Boolean(r);
      } catch {
        hasRtree = false;
      }
      let hasFtsTbl = false;
      let hasNameIdx = false;
      let hasStopModesTbl = false;
      try {
        hasFtsTbl = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stops_fts'").get(),
        );
        hasNameIdx = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='index' AND name='idx_stops_name_lower'").get(),
        );
        hasStopModesTbl = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stop_modes'").get(),
        );
      } catch {
        // ignore inspection errors
      }
      let stopTimesReady = false;
      let needsStopTimesHeal = false;
      let stopModesReady = false;
      let stopTimesVersion: 1 | 2 = 1;
      try {
        const stRow = db
          .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
          .get() as { value?: string } | undefined;
        stopTimesReady = stRow?.value === '1';
        const modesRow = db
          .prepare("SELECT value FROM meta WHERE key = 'stopModesReady'")
          .get() as { value?: string } | undefined;
        stopModesReady = modesRow?.value === '1';
        const verRow = db
          .prepare("SELECT value FROM meta WHERE key = 'stopTimesSchemaVersion'")
          .get() as { value?: string } | undefined;
        if (verRow?.value === '2') {
          const hasV2Tbl = Boolean(
            db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='st_trip_patterns'").get(),
          );
          if (hasV2Tbl) {
            stopTimesVersion = 2;
            if (stopTimesReady) {
              const tpCount = Number(
                (db.prepare('SELECT COUNT(*) AS c FROM st_trip_patterns').get() as { c?: number } | undefined)?.c ?? 0,
              );
              if (tpCount === 0) {
                stopTimesReady = false;
                needsStopTimesHeal = true;
              } else if (!this.checkV2Integrity(db)) {
                // Keep serving existing rows so feeds never go dark; heal asynchronously!
                needsStopTimesHeal = true;
              }
            }
          }
        }
      } catch {
        // ignore meta inspection errors
      }
      return {
        hasRtree,
        hasFts: hasFtsTbl && hasNameIdx,
        hasStopModesTbl,
        stopTimesReady,
        needsStopTimesHeal,
        stopModesReady,
        stopTimesVersion,
      };
    };

    const evictIfNeeded = () => {
      if (this.openDbs.size < this.maxOpenDbs) return;
      let victimKey: string | undefined;
      for (const candKey of this.openDbs.keys()) {
        if (
          !this.inFlightStopTimes.has(`${candKey}:normal`) &&
          !this.inFlightStopTimes.has(`${candKey}:force`)
        ) {
          victimKey = candKey;
          break;
        }
      }
      if (victimKey) {
        const oldEntry = this.openDbs.get(victimKey);
        this.openDbs.delete(victimKey);
        try {
          oldEntry?.db.close();
        } catch {
          // ignore close error
        }
      }
    };

    try {
      if (!needWrite) {
        let roDb = openSqliteDatabase(filePath, true);
        roDb.exec(
          'PRAGMA busy_timeout = 5000; PRAGMA cache_size = -8192; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0; PRAGMA query_only = ON;',
        );
        let flags = inspectFlags(roDb);
        const needsSchemaUpgrade =
          !flags.hasFts ||
          !flags.hasStopModesTbl ||
          (flags.stopTimesReady && !flags.stopModesReady);

        if (needsSchemaUpgrade) {
          try {
            roDb.close();
          } catch {
            // ignore
          }
          const rwDb = openSqliteDatabase(filePath, false);
          try {
            rwDb.exec(
              'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -2048; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0;',
            );
            this.ensureSearchIndexes(rwDb);
            this.ensureStopModes(rwDb);
            try {
              rwDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
            } catch {
              // Non-fatal
            }
          } finally {
            try {
              rwDb.close();
            } catch {
              // ignore
            }
          }
          roDb = openSqliteDatabase(filePath, true);
          roDb.exec(
            'PRAGMA busy_timeout = 5000; PRAGMA cache_size = -8192; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0; PRAGMA query_only = ON;',
          );
          flags = inspectFlags(roDb);
        }

        evictIfNeeded();
        const entry: OpenDbEntry = {
          db: roDb,
          readonly: true,
          hasRtree: flags.hasRtree,
          hasFts: flags.hasFts,
          hasStopModes: flags.hasStopModesTbl,
          stopTimesReady: flags.stopTimesReady,
          needsStopTimesHeal: flags.needsStopTimesHeal,
          stopTimesVersion: flags.stopTimesVersion,
          stmts: new Map(),
        };
        this.openDbs.set(key, entry);
        return entry;
      }

      const db = openSqliteDatabase(filePath, false);
      db.exec(
        'PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -2048; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0;',
      );
      const flags = inspectFlags(db);
      const hasFts = flags.hasFts ? true : this.ensureSearchIndexes(db);
      evictIfNeeded();
      const entry: OpenDbEntry = {
        db,
        readonly: false,
        hasRtree: flags.hasRtree,
        hasFts,
        hasStopModes: flags.hasStopModesTbl,
        stopTimesReady: flags.stopTimesReady,
        needsStopTimesHeal: flags.needsStopTimesHeal,
        stopTimesVersion: flags.stopTimesVersion,
        stmts: new Map(),
      };
      this.ensureStopModes(db);
      this.openDbs.set(key, entry);
      return entry;
    } catch {
      return null;
    }
  }

  private ensureStopModes(db: SqliteDb): void {
    try {
      db.exec('CREATE TABLE IF NOT EXISTS stop_modes (stop_id TEXT PRIMARY KEY, route_types TEXT NOT NULL);');
      const modesRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopModesReady'")
        .get() as { value?: string } | undefined;
      if (modesRow?.value === '1') return;
      const stRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
        .get() as { value?: string } | undefined;
      if (stRow?.value !== '1') return;

      const verRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopTimesSchemaVersion'")
        .get() as { value?: string } | undefined;
      const isV2 =
        verRow?.value === '2' &&
        Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='st_trip_patterns'").get(),
        );

      db.transaction(() => {
        if (isV2) {
          db.exec(`
            INSERT OR REPLACE INTO stop_modes (stop_id, route_types)
            SELECT s.stop_id, GROUP_CONCAT(DISTINCT r.route_type)
            FROM st_pattern_stops ps
            JOIN st_trip_patterns tp ON tp.pattern_id = ps.pattern_id
            JOIN trips t ON t.rowid = tp.trip_rid
            JOIN routes r ON r.route_id = t.route_id
            JOIN stops s ON s.rowid = ps.stop_rid
            WHERE r.route_type IS NOT NULL
            GROUP BY ps.stop_rid;
          `);
        } else {
          db.exec(`
            INSERT OR REPLACE INTO stop_modes (stop_id, route_types)
            SELECT st.stop_id, GROUP_CONCAT(DISTINCT r.route_type)
            FROM stop_times st
            JOIN trips t ON t.trip_id = st.trip_id
            JOIN routes r ON r.route_id = t.route_id
            WHERE r.route_type IS NOT NULL
            GROUP BY st.stop_id;
          `);
        }
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopModesReady', '1')").run();
      })();
    } catch {
      // Non-fatal: stops still render with feed defaultType / is_metro
    }
  }

  private ensureSearchIndexes(db: SqliteDb): boolean {
    try {
      db.exec(`
        CREATE INDEX IF NOT EXISTS idx_stops_name_lower ON stops(LOWER(name));
        CREATE INDEX IF NOT EXISTS idx_stops_code_lower ON stops(LOWER(code));
        CREATE INDEX IF NOT EXISTS idx_stops_metro ON stops(is_metro) WHERE is_metro = 1;
        CREATE INDEX IF NOT EXISTS idx_routes_long_lower ON routes(LOWER(long_name));
        CREATE INDEX IF NOT EXISTS idx_se_date_exc ON service_exceptions(date, exception_type, service_id);
      `);
      try {
        db.exec(
          'CREATE INDEX IF NOT EXISTS idx_stp_pat_time ON st_trip_patterns(pattern_id, start_sec, end_sec);',
        );
      } catch {
        // Table may not exist yet before stop_times indexing
      }
    } catch {
      // Non-fatal fallback if SQLite driver restricts expression/partial indexes
    }
    try {
      const existingFts = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stops_fts'")
        .get();
      if (!existingFts) {
        db.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS stops_fts USING fts5(
            stop_id UNINDEXED,
            name,
            code,
            content='stops',
            content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 2'
          );
          INSERT INTO stops_fts(stops_fts) VALUES('rebuild');
        `);
      }
      return true;
    } catch {
      return false;
    }
  }

  private getStmt(entry: OpenDbEntry, key: string, sql: string): SqliteStmt {
    let stmt = entry.stmts.get(key);
    if (!stmt) {
      stmt = entry.db.prepare(sql);
      entry.stmts.set(key, stmt);
    }
    return stmt;
  }

  /** Exposed strictly for tests/diagnostics verifying cached prepared statement reuse & R-Tree availability. */
  getDiagnostics(
    feedId: string,
  ): { hasRtree: boolean; hasFts: boolean; cachedStatements: number; driver: string } | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    return {
      hasRtree: entry.hasRtree,
      hasFts: entry.hasFts,
      cachedStatements: entry.stmts.size,
      driver: this.runtimeDriver,
    };
  }

  private closeDbByKey(storageKey: string): void {
    this.existingDbCache.delete(storageKey);
    const entry = this.openDbs.get(storageKey);
    if (entry) {
      this.openDbs.delete(storageKey);
      try {
        entry.db.close();
      } catch {
        // ignore
      }
    }
  }

  closeAll(): void {
    for (const entry of this.openDbs.values()) {
      try {
        entry.db.close();
      } catch {
        // ignore
      }
    }
    this.openDbs.clear();
  }

  /**
   * Atomically writes a CompactGtfsIndex into `<storageKey>/gtfs.sqlite` including an R-Tree
   * 2D spatial index (`stops_rtree`) for O(log N) bounding-box queries.
   */
  async saveCompactIndex(
    feedId: string,
    url: string,
    idx: CompactGtfsIndex,
    options?: { forceResetStopTimes?: boolean },
  ): Promise<void> {
    if (!this.enabled) return;
    const key = this.getStorageKey(feedId, url);
    const dir = path.join(this.cacheDir, key);
    await fsp.mkdir(dir, { recursive: true });

    const finalPath = this.dbPath(key);
    const tmpPath = `${finalPath}.tmp_${process.pid}_${Date.now()}`;

    this.closeDbByKey(key);

    const db = openSqliteDatabase(tmpPath, false);
    try {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;');

      db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE stops (
          stop_id TEXT PRIMARY KEY,
          code TEXT,
          name TEXT NOT NULL,
          desc_text TEXT,
          lat REAL NOT NULL,
          lon REAL NOT NULL,
          location_type INTEGER,
          parent_station TEXT,
          is_metro INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE routes (
          route_id TEXT PRIMARY KEY,
          short_name TEXT NOT NULL,
          short_upper TEXT NOT NULL,
          long_name TEXT NOT NULL,
          route_type INTEGER
        );
        CREATE TABLE trips (
          trip_id TEXT PRIMARY KEY,
          route_id TEXT NOT NULL,
          service_id TEXT,
          headsign TEXT NOT NULL,
          direction_id INTEGER NOT NULL,
          shape_id TEXT NOT NULL
        );
        CREATE TABLE shapes (
          shape_id TEXT PRIMARY KEY,
          coords BLOB NOT NULL
        );
        CREATE TABLE services (
          service_id TEXT PRIMARY KEY,
          mon INTEGER NOT NULL,
          tue INTEGER NOT NULL,
          wed INTEGER NOT NULL,
          thu INTEGER NOT NULL,
          fri INTEGER NOT NULL,
          sat INTEGER NOT NULL,
          sun INTEGER NOT NULL,
          start_date TEXT NOT NULL,
          end_date TEXT NOT NULL
        );
        CREATE TABLE service_exceptions (
          service_id TEXT NOT NULL,
          date TEXT NOT NULL,
          exception_type INTEGER NOT NULL
        );
        CREATE TABLE st_patterns (
          pattern_id INTEGER PRIMARY KEY,
          stop_rids BLOB NOT NULL,
          seqs BLOB NOT NULL,
          deltas BLOB NOT NULL
        );
        CREATE TABLE st_pattern_stops (
          stop_rid INTEGER NOT NULL,
          pattern_id INTEGER NOT NULL,
          stop_idx INTEGER NOT NULL,
          delta_sec INTEGER,
          seq INTEGER NOT NULL,
          PRIMARY KEY (stop_rid, pattern_id, stop_idx)
        ) WITHOUT ROWID;
        CREATE TABLE st_trip_patterns (
          trip_rid INTEGER PRIMARY KEY,
          pattern_id INTEGER NOT NULL,
          start_sec INTEGER NOT NULL,
          end_sec INTEGER NOT NULL
        );
      `);

      const insertMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
      const insertStop = db.prepare(
        'INSERT OR REPLACE INTO stops (stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const insertRoute = db.prepare(
        'INSERT OR REPLACE INTO routes (route_id, short_name, short_upper, long_name, route_type) VALUES (?, ?, ?, ?, ?)',
      );
      const insertTrip = db.prepare(
        'INSERT OR REPLACE INTO trips (trip_id, route_id, service_id, headsign, direction_id, shape_id) VALUES (?, ?, ?, ?, ?, ?)',
      );
      const insertShape = db.prepare('INSERT OR REPLACE INTO shapes (shape_id, coords) VALUES (?, ?)');
      const insertSvc = db.prepare(
        'INSERT OR REPLACE INTO services (service_id, mon, tue, wed, thu, fri, sat, sun, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      const insertExc = db.prepare(
        'INSERT INTO service_exceptions (service_id, date, exception_type) VALUES (?, ?, ?)',
      );

      db.transaction(() => {
        insertMeta.run('url', url);
        insertMeta.run('savedAt', String(Date.now()));
        insertMeta.run('agencyTimezone', idx.agencyTimezone || 'Europe/Rome');
        insertMeta.run('hasMetroRoutes', idx.hasMetroRoutes ? '1' : '0');
        insertMeta.run('stopTimesReady', '0');
        insertMeta.run('stopTimesSchemaVersion', '2');

        for (const [stopId, s] of idx.stops) {
          insertStop.run(
            stopId,
            s.code ?? null,
            s.name,
            s.desc ?? null,
            s.lat,
            s.lon,
            s.locationType ?? null,
            s.parentStation ?? null,
            idx.metroStopIds?.has(stopId) ? 1 : 0,
          );
        }

        for (const [routeId, r] of idx.routes) {
          insertRoute.run(
            routeId,
            r.shortName,
            r.shortName.trim().toUpperCase(),
            r.longName,
            r.routeType ?? null,
          );
        }

        for (const [tripId, t] of idx.trips) {
          insertTrip.run(
            tripId,
            t.routeId,
            t.serviceId ?? null,
            t.headsign,
            t.directionId,
            t.shapeId,
          );
        }

        for (const [shapeId, arr] of idx.shapes) {
          const buf = Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
          insertShape.run(shapeId, buf);
        }

        if (idx.calendar) {
          for (const [svcId, c] of idx.calendar) {
            insertSvc.run(
              svcId,
              c.days[0] ? 1 : 0,
              c.days[1] ? 1 : 0,
              c.days[2] ? 1 : 0,
              c.days[3] ? 1 : 0,
              c.days[4] ? 1 : 0,
              c.days[5] ? 1 : 0,
              c.days[6] ? 1 : 0,
              c.startDate,
              c.endDate,
            );
          }
        }

        if (idx.calendarDates) {
          for (const [svcId, list] of idx.calendarDates) {
            for (const ex of list) {
              insertExc.run(svcId, ex.date, ex.exceptionType);
            }
          }
        }
      })();

      // Build R-Tree 2D spatial index on stops (falls back gracefully to B-Tree if unavailable)
      try {
        db.exec(`
          CREATE VIRTUAL TABLE stops_rtree USING rtree(id, min_lat, max_lat, min_lon, max_lon);
          INSERT INTO stops_rtree (id, min_lat, max_lat, min_lon, max_lon)
          SELECT rowid, lat, lat, lon, lon FROM stops;
        `);
      } catch {
        // Fallback B-Tree index still created below
      }

      db.exec(`
        CREATE INDEX idx_stops_lat_lon ON stops(lat, lon);
        CREATE INDEX idx_stops_name ON stops(name);
        CREATE INDEX idx_routes_short_upper ON routes(short_upper);
        CREATE INDEX idx_trips_route_dir ON trips(route_id, direction_id);
        CREATE INDEX idx_se_svc ON service_exceptions(service_id);
        CREATE INDEX idx_se_date_exc ON service_exceptions(date, exception_type, service_id);
      `);
      this.ensureSearchIndexes(db);

      if (!options?.forceResetStopTimes && fs.existsSync(finalPath)) {
        try {
          const oldDb = openSqliteDatabase(finalPath, true);
          const readyRow = oldDb
            .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
            .get() as { value?: string } | undefined;
          const urlRow = oldDb
            .prepare("SELECT value FROM meta WHERE key = 'url'")
            .get() as { value?: string } | undefined;
          const verRow = oldDb
            .prepare("SELECT value FROM meta WHERE key = 'stopTimesSchemaVersion'")
            .get() as { value?: string } | undefined;
          oldDb.close();
          if (readyRow?.value === '1' && urlRow?.value === url && verRow?.value === '2') {
            db.exec(`ATTACH DATABASE '${finalPath.replace(/'/g, "''")}' AS old_db`);
            try {
              const oldStopToNew = new Map<number, number>();
              const stopMapRows = db
                .prepare(
                  'SELECT os.rowid AS old_rid, ns.rowid AS new_rid FROM old_db.stops os JOIN stops ns ON ns.stop_id = os.stop_id',
                )
                .all() as Array<{ old_rid: number; new_rid: number }>;
              for (const r of stopMapRows) oldStopToNew.set(r.old_rid, r.new_rid);

              const oldTripToNew = new Map<number, number>();
              const tripMapRows = db
                .prepare(
                  'SELECT ot.rowid AS old_rid, nt.rowid AS new_rid FROM old_db.trips ot JOIN trips nt ON nt.trip_id = ot.trip_id',
                )
                .all() as Array<{ old_rid: number; new_rid: number }>;
              for (const r of tripMapRows) oldTripToNew.set(r.old_rid, r.new_rid);

              const insPat = db.prepare(
                'INSERT INTO st_patterns (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)',
              );
              const insPatStop = db.prepare(
                'INSERT INTO st_pattern_stops (stop_rid, pattern_id, stop_idx, delta_sec, seq) VALUES (?, ?, ?, ?, ?)',
              );
              const insTripPat = db.prepare(
                'INSERT INTO st_trip_patterns (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)',
              );

              const oldPats = db
                .prepare('SELECT pattern_id, stop_rids, seqs, deltas FROM old_db.st_patterns')
                .all() as Array<{
                pattern_id: number;
                stop_rids: Buffer | Uint8Array;
                seqs: Buffer | Uint8Array;
                deltas: Buffer | Uint8Array;
              }>;
              const oldTripPats = db
                .prepare('SELECT trip_rid, pattern_id, start_sec, end_sec FROM old_db.st_trip_patterns')
                .all() as Array<{
                trip_rid: number;
                pattern_id: number;
                start_sec: number;
                end_sec: number;
              }>;

              db.transaction(() => {
                const keptPatterns = new Set<number>();
                for (const p of oldPats) {
                  const rawStops = toAlignedInt32Array(p.stop_rids);
                  const rawSeqs = toAlignedInt32Array(p.seqs);
                  const rawDeltas = toAlignedInt32Array(p.deltas);
                  const remappedStops = new Int32Array(rawStops.length);
                  let valid = true;
                  for (let i = 0; i < rawStops.length; i++) {
                    const nr = oldStopToNew.get(rawStops[i]);
                    if (nr === undefined) {
                      valid = false;
                      break;
                    }
                    remappedStops[i] = nr;
                  }
                  if (!valid) continue;
                  keptPatterns.add(p.pattern_id);
                  insPat.run(
                    p.pattern_id,
                    Buffer.from(remappedStops.buffer, remappedStops.byteOffset, remappedStops.byteLength),
                    Buffer.from(rawSeqs.buffer, rawSeqs.byteOffset, rawSeqs.byteLength),
                    Buffer.from(rawDeltas.buffer, rawDeltas.byteOffset, rawDeltas.byteLength),
                  );
                  for (let i = 0; i < remappedStops.length; i++) {
                    const d = rawDeltas[i];
                    insPatStop.run(remappedStops[i], p.pattern_id, i, d === MISSING_SEC_SENTINEL ? null : d, rawSeqs[i]);
                  }
                }
                for (const tp of oldTripPats) {
                  const newTid = oldTripToNew.get(tp.trip_rid);
                  if (newTid === undefined || !keptPatterns.has(tp.pattern_id)) continue;
                  insTripPat.run(newTid, tp.pattern_id, tp.start_sec, tp.end_sec);
                }
                insertMeta.run('stopTimesReady', '1');
                insertMeta.run('stopTimesSchemaVersion', '2');
              })();
              db.exec(`
                CREATE INDEX idx_stp_pat ON st_trip_patterns(pattern_id);
                CREATE INDEX idx_stp_window ON st_trip_patterns(start_sec, end_sec);
              `);
            } finally {
              db.exec('DETACH DATABASE old_db');
            }
          }
        } catch {
          // Non-fatal: next ensureStopTimesIndexed() will rebuild v2 cleanly
        }
      }

      db.exec('PRAGMA optimize; PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();

      await fsp.rm(`${finalPath}-wal`, { force: true }).catch(() => undefined);
      await fsp.rm(`${finalPath}-shm`, { force: true }).catch(() => undefined);
      await fsp.rename(tmpPath, finalPath);
      this.existingDbCache.set(key, true);
    } catch (err) {
      try {
        db.close();
      } catch {
        // ignore
      }
      await fsp.rm(tmpPath, { force: true }).catch(() => undefined);
      throw err;
    }
  }

  /**
   * Streams `stop_times.txt` directly into SQLite using A2 pattern deduplication (schema v2):
   * identical (stop_rid, seq, delta_sec) sequences share a single compact Int32Array BLOB in
   * `st_patterns`, cutting `stop_times` disk footprint by ~75-90% while preserving exact results.
   */
  async ensureStopTimesIndexed(
    feedId: string,
    url: string,
    headers: Record<string, string> = {},
    forceRefresh = false,
  ): Promise<boolean> {
    if (!this.enabled || !url || url.startsWith('http://localhost')) return false;
    const key = this.getStorageKey(feedId, url);
    if (!fs.existsSync(this.dbPath(key))) return false;

    const inflightKey = `${key}:${forceRefresh ? 'force' : 'normal'}`;
    const existing = this.inFlightStopTimes.get(inflightKey);
    if (existing) return existing;

    const task = (async () => {
      const entry = this.getEntry(feedId, url, true);
      if (!entry) return false;
      const { db } = entry;

      if (!forceRefresh) {
        try {
          if (entry.stopTimesReady && entry.stopTimesVersion === 2 && !entry.needsStopTimesHeal) {
            return true;
          }
        } catch {
          return false;
        }
      }

      let didRefreshMeta = false;
      const runPass = async (): Promise<'ok' | 'stale_mismatch' | 'failed'> => {
        const stopIdToRid = new Map<string, number>();
        for (const r of db.prepare('SELECT rowid, stop_id FROM stops').all() as Array<{
          rowid: number;
          stop_id: string;
        }>) {
          stopIdToRid.set(r.stop_id, r.rowid);
        }
        const tripIdToRid = new Map<string, number>();
        for (const r of db.prepare('SELECT rowid, trip_id FROM trips').all() as Array<{
          rowid: number;
          trip_id: string;
        }>) {
          tripIdToRid.set(r.trip_id, r.rowid);
        }
        if (stopIdToRid.size === 0 || tripIdToRid.size === 0) return 'failed';

        // Use disk-backed temp sorting so large unsorted feeds (e.g. Roma 6.5M rows, Torino GTT)
        // stay <20 MB RAM on 1 GiB VMs and never lose interleaved rows or create orphan patterns.
        db.exec(`
          PRAGMA temp_store = FILE;
          DROP TABLE IF EXISTS temp.raw_st;
          DROP TABLE IF EXISTS st_patterns_stage;
          DROP TABLE IF EXISTS st_pattern_stops_stage;
          DROP TABLE IF EXISTS st_trip_patterns_stage;
          CREATE TEMP TABLE raw_st (
            trip_rid INTEGER NOT NULL,
            stop_rid INTEGER NOT NULL,
            seq INTEGER NOT NULL,
            sec INTEGER NOT NULL
          );
        `);

        const insRaw = db.prepare('INSERT INTO raw_st (trip_rid, stop_rid, seq, sec) VALUES (?, ?, ?, ?)');
        const rawBatch: Array<[number, number, number, number]> = [];
        let totalRawRows = 0;

        const flushRawBatch = db.transaction(() => {
          for (let i = 0; i < rawBatch.length; i++) {
            const b = rawBatch[i];
            insRaw.run(b[0], b[1], b[2], b[3]);
          }
        });

        let tripCol = -1;
        let stopCol = -1;
        let seqCol = -1;
        let arrCol = -1;
        let depCol = -1;

        const completed = await streamZipEntryLines(
          url,
          'stop_times.txt',
          (line, lineIdx) => {
            if (lineIdx === 0) {
              const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
              const hdrs = parseCsvLine(cleaned).map((h) => h.trim());
              tripCol = hdrs.indexOf('trip_id');
              stopCol = hdrs.indexOf('stop_id');
              seqCol = hdrs.indexOf('stop_sequence');
              arrCol = hdrs.indexOf('arrival_time');
              depCol = hdrs.indexOf('departure_time');
              return tripCol >= 0 && stopCol >= 0;
            }
            const cols = parseCsvLine(line);
            const tid = (cols[tripCol] || '').trim();
            const sid = (cols[stopCol] || '').trim();
            if (!tid || !sid) return;
            const tripRid = tripIdToRid.get(tid);
            const stopRid = stopIdToRid.get(sid);
            if (tripRid === undefined || stopRid === undefined) return;
            const seq = Number(cols[seqCol] || 0);
            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            const sec = rawTime ? parseGtfsClockToSec(rawTime) : undefined;
            rawBatch.push([
              tripRid,
              stopRid,
              Number.isFinite(seq) ? Math.trunc(seq) : 0,
              sec !== undefined ? Math.trunc(sec) : MISSING_SEC_SENTINEL,
            ]);
            totalRawRows++;
            if (rawBatch.length >= 15_000) {
              flushRawBatch();
              rawBatch.length = 0;
            }
          },
          headers,
          120_000,
        );

        if (rawBatch.length > 0) {
          flushRawBatch();
          rawBatch.length = 0;
        }

        // CRITICAL: Never commit partial/truncated stop_times or stamp stopTimesReady = '1'!
        if (!completed || totalRawRows === 0) {
          db.exec('DROP TABLE IF EXISTS temp.raw_st;');
          return 'failed';
        }

        const totalTripsInDb = tripIdToRid.size;
        stopIdToRid.clear();
        tripIdToRid.clear();

        db.exec(`
          CREATE TABLE st_patterns_stage (
            pattern_id INTEGER PRIMARY KEY,
            stop_rids BLOB NOT NULL,
            seqs BLOB NOT NULL,
            deltas BLOB NOT NULL
          );
          CREATE TABLE st_pattern_stops_stage (
            stop_rid INTEGER NOT NULL,
            pattern_id INTEGER NOT NULL,
            stop_idx INTEGER NOT NULL,
            delta_sec INTEGER,
            seq INTEGER NOT NULL,
            PRIMARY KEY (stop_rid, pattern_id, stop_idx)
          ) WITHOUT ROWID;
          CREATE TABLE st_trip_patterns_stage (
            trip_rid INTEGER PRIMARY KEY,
            pattern_id INTEGER NOT NULL,
            start_sec INTEGER NOT NULL,
            end_sec INTEGER NOT NULL
          );
        `);

        const insPat = db.prepare(
          'INSERT INTO st_patterns_stage (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)',
        );
        const insPatStop = db.prepare(
          'INSERT INTO st_pattern_stops_stage (stop_rid, pattern_id, stop_idx, delta_sec, seq) VALUES (?, ?, ?, ?, ?)',
        );
        const insTripPat = db.prepare(
          'INSERT OR REPLACE INTO st_trip_patterns_stage (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)',
        );

        const patternKeyToId = new Map<string, number>();
        let nextPatternId = 1;
        let totalRows = 0;
        let matchedTrips = 0;

        db.exec('CREATE INDEX temp.idx_raw_st_trip ON raw_st(trip_rid, seq);');
        const rangeRow = db.prepare('SELECT MIN(trip_rid) AS mn, MAX(trip_rid) AS mx FROM raw_st').get() as
          | { mn: number | null; mx: number | null }
          | undefined;
        const minRid = Number(rangeRow?.mn ?? 0);
        const maxRid = Number(rangeRow?.mx ?? -1);
        const chunkStmt = db.prepare(
          'SELECT trip_rid, stop_rid, seq, sec FROM raw_st WHERE trip_rid >= ? AND trip_rid < ? ORDER BY trip_rid, seq',
        );

        const flushChunk = db.transaction((rows: Array<{ trip_rid: number; stop_rid: number; seq: number; sec: number }>) => {
          let curTripRid = -1;
          let curRows: Array<{ stopRid: number; seq: number; sec: number }> = [];

          const flushTrip = () => {
            if (curTripRid < 0 || curRows.length === 0) return;
            let startSec = 0;
            let foundStart = false;
            let endSec = 0;
            for (let i = 0; i < curRows.length; i++) {
              const s = curRows[i].sec;
              if (s !== MISSING_SEC_SENTINEL) {
                if (!foundStart) {
                  startSec = s;
                  foundStart = true;
                }
                endSec = s;
              }
            }
            const n = curRows.length;
            const stopRids = new Int32Array(n);
            const seqs = new Int32Array(n);
            const deltas = new Int32Array(n);
            for (let i = 0; i < n; i++) {
              const r = curRows[i];
              stopRids[i] = r.stopRid;
              seqs[i] = r.seq;
              deltas[i] = r.sec === MISSING_SEC_SENTINEL ? MISSING_SEC_SENTINEL : r.sec - startSec;
            }
            const hasher = crypto.createHash('sha1');
            hasher.update(Buffer.from(stopRids.buffer, stopRids.byteOffset, stopRids.byteLength));
            hasher.update(Buffer.from(seqs.buffer, seqs.byteOffset, seqs.byteLength));
            hasher.update(Buffer.from(deltas.buffer, deltas.byteOffset, deltas.byteLength));
            const patKey = hasher.digest('base64');

            let patId = patternKeyToId.get(patKey);
            if (patId === undefined) {
              patId = nextPatternId++;
              patternKeyToId.set(patKey, patId);
              insPat.run(
                patId,
                Buffer.from(stopRids.buffer, stopRids.byteOffset, stopRids.byteLength),
                Buffer.from(seqs.buffer, seqs.byteOffset, seqs.byteLength),
                Buffer.from(deltas.buffer, deltas.byteOffset, deltas.byteLength),
              );
              for (let j = 0; j < n; j++) {
                const d = deltas[j];
                insPatStop.run(stopRids[j], patId, j, d === MISSING_SEC_SENTINEL ? null : d, seqs[j]);
              }
            }
            insTripPat.run(curTripRid, patId, startSec, endSec);
            matchedTrips++;
            totalRows += n;
          };

          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (r.trip_rid !== curTripRid) {
              flushTrip();
              curTripRid = r.trip_rid;
              curRows = [];
            }
            curRows.push({ stopRid: r.stop_rid, seq: r.seq, sec: r.sec });
          }
          flushTrip();
        });

        const RID_STEP = 500;
        for (let lo = minRid; lo <= maxRid; lo += RID_STEP) {
          const rows = chunkStmt.all(lo, lo + RID_STEP) as Array<{
            trip_rid: number;
            stop_rid: number;
            seq: number;
            sec: number;
          }>;
          if (rows.length > 0) flushChunk(rows);
        }

        db.exec('DROP TABLE IF EXISTS temp.raw_st;');

        if (totalRows === 0) {
          db.exec(`
            DROP TABLE IF EXISTS st_patterns_stage;
            DROP TABLE IF EXISTS st_pattern_stops_stage;
            DROP TABLE IF EXISTS st_trip_patterns_stage;
          `);
          return 'failed';
        }
        if (totalTripsInDb > 200 && matchedTrips < totalTripsInDb * 0.7) {
          console.warn(
            `[GtfsSqliteStore] Stale trips mismatch (${feedId}): ${matchedTrips}/${totalTripsInDb}`,
          );
          db.exec(`
            DROP TABLE IF EXISTS st_patterns_stage;
            DROP TABLE IF EXISTS st_pattern_stops_stage;
            DROP TABLE IF EXISTS st_trip_patterns_stage;
          `);
          return 'stale_mismatch';
        }

        db.transaction(() => {
          db.exec(`
            DROP TABLE IF EXISTS stop_times;
            DROP TABLE IF EXISTS st_patterns;
            DROP TABLE IF EXISTS st_pattern_stops;
            DROP TABLE IF EXISTS st_trip_patterns;
            DROP INDEX IF EXISTS idx_stps_pat;
            DROP INDEX IF EXISTS idx_stps_window;
            DROP INDEX IF EXISTS idx_stp_pat;
            DROP INDEX IF EXISTS idx_stp_window;
            ALTER TABLE st_patterns_stage RENAME TO st_patterns;
            ALTER TABLE st_pattern_stops_stage RENAME TO st_pattern_stops;
            ALTER TABLE st_trip_patterns_stage RENAME TO st_trip_patterns;
            CREATE INDEX IF NOT EXISTS idx_stp_pat ON st_trip_patterns(pattern_id);
            CREATE INDEX IF NOT EXISTS idx_stp_pat_time ON st_trip_patterns(pattern_id, start_sec, end_sec);
            CREATE INDEX IF NOT EXISTS idx_stp_window ON st_trip_patterns(start_sec, end_sec);
          `);
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesSchemaVersion', '2')").run();
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1')").run();
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopModesReady', '0')").run();
        })();
        entry.stmts.clear();
        entry.stopTimesReady = true;
        entry.needsStopTimesHeal = false;
        entry.stopTimesVersion = 2;
        this.ensureStopModes(db);
        try {
          const avRow = db.prepare('PRAGMA auto_vacuum').get() as { auto_vacuum?: number } | undefined;
          const flRow = db.prepare('PRAGMA freelist_count').get() as { freelist_count?: number } | undefined;
          const freePages = Number(flRow?.freelist_count ?? 0);
          if (Number(avRow?.auto_vacuum ?? 0) !== 2 && freePages > 512) {
            // One-time compaction for legacy v1 DBs created with auto_vacuum = NONE
            db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM;');
          } else {
            db.exec('PRAGMA incremental_vacuum;');
          }
          db.exec('PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // Non-fatal
        }
        this.closeDbByKey(key);
        return 'ok';
      };

      try {
        let outcome = await runPass();
        if (outcome === 'stale_mismatch' && !didRefreshMeta) {
          didRefreshMeta = true;
          const refreshed = await this.refreshMetadataInPlace(db, url, headers);
          if (refreshed) {
            outcome = await runPass();
          }
        }
        return outcome === 'ok';
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[GtfsSqliteStore] ensureStopTimesIndexed failed (${feedId}): ${msg}`);
        try {
          db.exec(`
            DROP TABLE IF EXISTS temp.raw_st;
            DROP TABLE IF EXISTS st_patterns_stage;
            DROP TABLE IF EXISTS st_pattern_stops_stage;
            DROP TABLE IF EXISTS st_trip_patterns_stage;
          `);
        } catch {
          // ignore cleanup error
        }
        return false;
      } finally {
        this.inFlightStopTimes.delete(inflightKey);
      }
    })();

    this.inFlightStopTimes.set(inflightKey, task);
    return task;
  }

  /**
   * Converts an existing v1 `stop_times` SQLite DB directly into A2 schema v2 on disk
   * (without re-downloading the remote GTFS ZIP) and compacts the file with VACUUM.
   */
  compactV1FileToV2(sqliteFilePath: string): {
    trips: number;
    patterns: number;
    rawRows: number;
    beforeBytes: number;
    afterBytes: number;
  } {
    const beforeBytes = fs.existsSync(sqliteFilePath) ? fs.statSync(sqliteFilePath).size : 0;
    const db = openSqliteDatabase(sqliteFilePath, false);
    try {
      db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;');
      const stopIdToRid = new Map<string, number>();
      for (const r of db.prepare('SELECT rowid, stop_id FROM stops').all() as Array<{
        rowid: number;
        stop_id: string;
      }>) {
        stopIdToRid.set(r.stop_id, r.rowid);
      }
      const tripIdToRid = new Map<string, number>();
      for (const r of db.prepare('SELECT rowid, trip_id FROM trips').all() as Array<{
        rowid: number;
        trip_id: string;
      }>) {
        tripIdToRid.set(r.trip_id, r.rowid);
      }

      db.exec(`
        DROP TABLE IF EXISTS st_patterns_stage;
        DROP TABLE IF EXISTS st_pattern_stops_stage;
        DROP TABLE IF EXISTS st_trip_patterns_stage;
        CREATE TABLE st_patterns_stage (
          pattern_id INTEGER PRIMARY KEY,
          stop_rids BLOB NOT NULL,
          seqs BLOB NOT NULL,
          deltas BLOB NOT NULL
        );
        CREATE TABLE st_pattern_stops_stage (
          stop_rid INTEGER NOT NULL,
          pattern_id INTEGER NOT NULL,
          stop_idx INTEGER NOT NULL,
          delta_sec INTEGER,
          seq INTEGER NOT NULL,
          PRIMARY KEY (stop_rid, pattern_id, stop_idx)
        ) WITHOUT ROWID;
        CREATE TABLE st_trip_patterns_stage (
          trip_rid INTEGER PRIMARY KEY,
          pattern_id INTEGER NOT NULL,
          start_sec INTEGER NOT NULL,
          end_sec INTEGER NOT NULL
        );
      `);

      const insPat = db.prepare(
        'INSERT INTO st_patterns_stage (pattern_id, stop_rids, seqs, deltas) VALUES (?, ?, ?, ?)',
      );
      const insPatStop = db.prepare(
        'INSERT INTO st_pattern_stops_stage (stop_rid, pattern_id, stop_idx, delta_sec, seq) VALUES (?, ?, ?, ?, ?)',
      );
      const insTripPat = db.prepare(
        'INSERT OR REPLACE INTO st_trip_patterns_stage (trip_rid, pattern_id, start_sec, end_sec) VALUES (?, ?, ?, ?)',
      );

      const patternKeyToId = new Map<string, number>();
      let nextPatternId = 1;
      let tripsCount = 0;
      let rawRows = 0;

      // Stream stop_times via iterate() and finish the read cursor BEFORE starting any writes
      // on the same better-sqlite3 connection (otherwise SQLite throws "connection is busy").
      // Deduplicating patterns first shrinks peak heap dramatically compared to .all().
      const pendingPatterns: Array<{
        patId: number;
        stopRids: Int32Array;
        seqs: Int32Array;
        deltas: Int32Array;
      }> = [];
      const pendingTripRids: number[] = [];
      const pendingPatIds: number[] = [];
      const pendingStartSecs: number[] = [];
      const pendingEndSecs: number[] = [];

      const stStmt = db.prepare(
        'SELECT trip_id, stop_id, seq, arrival_sec FROM stop_times ORDER BY trip_id, seq',
      );
      const rows = (
        typeof stStmt.iterate === 'function' ? stStmt.iterate() : stStmt.all()
      ) as Iterable<{
        trip_id: string;
        stop_id: string;
        seq: number;
        arrival_sec: number | null;
      }>;

      {
        let curTripId = '';
        let curTripRid = -1;
        let curRows: Array<{ stopRid: number; seq: number; sec: number }> = [];

        const flushTrip = () => {
          if (curTripRid < 0 || curRows.length === 0) return;
          let startSec = 0;
          let foundStart = false;
          let endSec = 0;
          for (let i = 0; i < curRows.length; i++) {
            const s = curRows[i].sec;
            if (s !== MISSING_SEC_SENTINEL) {
              if (!foundStart) {
                startSec = s;
                foundStart = true;
              }
              endSec = s;
            }
          }
          const n = curRows.length;
          const stopRids = new Int32Array(n);
          const seqs = new Int32Array(n);
          const deltas = new Int32Array(n);
          for (let i = 0; i < n; i++) {
            const r = curRows[i];
            stopRids[i] = r.stopRid;
            seqs[i] = r.seq;
            deltas[i] = r.sec === MISSING_SEC_SENTINEL ? MISSING_SEC_SENTINEL : r.sec - startSec;
          }
          const hasher = crypto.createHash('sha1');
          hasher.update(Buffer.from(stopRids.buffer, stopRids.byteOffset, stopRids.byteLength));
          hasher.update(Buffer.from(seqs.buffer, seqs.byteOffset, seqs.byteLength));
          hasher.update(Buffer.from(deltas.buffer, deltas.byteOffset, deltas.byteLength));
          const patKey = hasher.digest('base64');

          let patId = patternKeyToId.get(patKey);
          if (patId === undefined) {
            patId = nextPatternId++;
            patternKeyToId.set(patKey, patId);
            pendingPatterns.push({ patId, stopRids, seqs, deltas });
          }
          pendingTripRids.push(curTripRid);
          pendingPatIds.push(patId);
          pendingStartSecs.push(startSec);
          pendingEndSecs.push(endSec);
          tripsCount++;
          rawRows += n;
        };

        for (const r of rows) {
          const tripRid = tripIdToRid.get(r.trip_id);
          const stopRid = stopIdToRid.get(r.stop_id);
          if (tripRid === undefined || stopRid === undefined) continue;
          if (r.trip_id !== curTripId) {
            flushTrip();
            curTripId = r.trip_id;
            curTripRid = tripRid;
            curRows = [];
          }
          curRows.push({
            stopRid,
            seq: Math.trunc(r.seq),
            sec: r.arrival_sec === null ? MISSING_SEC_SENTINEL : Math.trunc(r.arrival_sec),
          });
        }
        flushTrip();
      }

      db.transaction(() => {
        for (let p = 0; p < pendingPatterns.length; p++) {
          const { patId, stopRids, seqs, deltas } = pendingPatterns[p];
          insPat.run(
            patId,
            Buffer.from(stopRids.buffer, stopRids.byteOffset, stopRids.byteLength),
            Buffer.from(seqs.buffer, seqs.byteOffset, seqs.byteLength),
            Buffer.from(deltas.buffer, deltas.byteOffset, deltas.byteLength),
          );
          for (let j = 0; j < stopRids.length; j++) {
            const d = deltas[j];
            insPatStop.run(stopRids[j], patId, j, d === MISSING_SEC_SENTINEL ? null : d, seqs[j]);
          }
        }
        for (let t = 0; t < pendingTripRids.length; t++) {
          insTripPat.run(
            pendingTripRids[t],
            pendingPatIds[t],
            pendingStartSecs[t],
            pendingEndSecs[t],
          );
        }

        db.exec(`
          DROP TABLE IF EXISTS stop_times;
          DROP TABLE IF EXISTS st_patterns;
          DROP TABLE IF EXISTS st_pattern_stops;
          DROP TABLE IF EXISTS st_trip_patterns;
          ALTER TABLE st_patterns_stage RENAME TO st_patterns;
          ALTER TABLE st_pattern_stops_stage RENAME TO st_pattern_stops;
          ALTER TABLE st_trip_patterns_stage RENAME TO st_trip_patterns;
        `);
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesSchemaVersion', '2')").run();
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1')").run();
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopModesReady', '0')").run();
      })();

      db.exec(`
        CREATE INDEX idx_stp_pat ON st_trip_patterns(pattern_id);
        CREATE INDEX idx_stp_window ON st_trip_patterns(start_sec, end_sec);
      `);
      this.ensureStopModes(db);
      db.exec('PRAGMA auto_vacuum = INCREMENTAL; VACUUM; PRAGMA optimize; PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();
      try { fs.rmSync(`${sqliteFilePath}-wal`, { force: true }); } catch {}
      try { fs.rmSync(`${sqliteFilePath}-shm`, { force: true }); } catch {}
      const afterBytes = fs.existsSync(sqliteFilePath) ? fs.statSync(sqliteFilePath).size : 0;
      return { trips: tripsCount, patterns: patternKeyToId.size, rawRows, beforeBytes, afterBytes };
    } catch (err) {
      try { db.close(); } catch {}
      throw err;
    }
  }

  private async refreshMetadataInPlace(
    db: SqliteDb,
    url: string,
    headers: Record<string, string>,
  ): Promise<boolean> {
    try {
      const files = await fetchSelectiveZipEntries(
        url,
        [
          'agency.txt',
          'stops.txt',
          'routes.txt',
          'trips.txt',
          'shapes.txt',
          'calendar.txt',
          'calendar_dates.txt',
        ],
        headers,
        60_000,
      );
      if (files.size === 0) return false;
      const idx = buildCompactGtfsIndex(files);
      if (idx.stops.size === 0 || idx.trips.size === 0) return false;

      db.transaction(() => {
        db.exec(`
          DELETE FROM stops;
          DELETE FROM routes;
          DELETE FROM trips;
          DELETE FROM shapes;
          DELETE FROM services;
          DELETE FROM service_exceptions;
        `);
        const insertMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
        const insertStop = db.prepare(
          'INSERT OR REPLACE INTO stops (stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        const insertRoute = db.prepare(
          'INSERT OR REPLACE INTO routes (route_id, short_name, short_upper, long_name, route_type) VALUES (?, ?, ?, ?, ?)',
        );
        const insertTrip = db.prepare(
          'INSERT OR REPLACE INTO trips (trip_id, route_id, service_id, headsign, direction_id, shape_id) VALUES (?, ?, ?, ?, ?, ?)',
        );
        const insertShape = db.prepare('INSERT OR REPLACE INTO shapes (shape_id, coords) VALUES (?, ?)');
        const insertSvc = db.prepare(
          'INSERT OR REPLACE INTO services (service_id, mon, tue, wed, thu, fri, sat, sun, start_date, end_date) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        );
        const insertExc = db.prepare(
          'INSERT INTO service_exceptions (service_id, date, exception_type) VALUES (?, ?, ?)',
        );

        insertMeta.run('savedAt', String(Date.now()));
        insertMeta.run('agencyTimezone', idx.agencyTimezone || 'Europe/Rome');
        insertMeta.run('hasMetroRoutes', idx.hasMetroRoutes ? '1' : '0');

        for (const [stopId, s] of idx.stops) {
          insertStop.run(
            stopId,
            s.code ?? null,
            s.name,
            s.desc ?? null,
            s.lat,
            s.lon,
            s.locationType ?? null,
            s.parentStation ?? null,
            idx.metroStopIds?.has(stopId) ? 1 : 0,
          );
        }
        for (const [routeId, r] of idx.routes) {
          insertRoute.run(
            routeId,
            r.shortName,
            r.shortName.trim().toUpperCase(),
            r.longName,
            r.routeType ?? null,
          );
        }
        for (const [tripId, t] of idx.trips) {
          insertTrip.run(tripId, t.routeId, t.serviceId ?? null, t.headsign, t.directionId, t.shapeId);
        }
        for (const [shapeId, coords] of idx.shapes) {
          insertShape.run(
            shapeId,
            Buffer.from(coords.buffer, coords.byteOffset, coords.byteLength),
          );
        }
        if (idx.calendar) {
          for (const [serviceId, c] of idx.calendar) {
            insertSvc.run(
              serviceId,
              c.days[0] ? 1 : 0,
              c.days[1] ? 1 : 0,
              c.days[2] ? 1 : 0,
              c.days[3] ? 1 : 0,
              c.days[4] ? 1 : 0,
              c.days[5] ? 1 : 0,
              c.days[6] ? 1 : 0,
              c.startDate,
              c.endDate,
            );
          }
        }
        if (idx.calendarDates) {
          for (const [serviceId, list] of idx.calendarDates) {
            for (const exc of list) {
              insertExc.run(serviceId, exc.date, exc.exceptionType);
            }
          }
        }

        const hasRtree = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stops_rtree'").get(),
        );
        if (hasRtree) {
          db.exec(`
            DELETE FROM stops_rtree;
            INSERT INTO stops_rtree (id, min_lat, max_lat, min_lon, max_lon)
            SELECT rowid, lat, lat, lon, lon FROM stops;
          `);
        }
        const hasFts = Boolean(
          db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stops_fts'").get(),
        );
        if (hasFts) {
          db.exec("INSERT INTO stops_fts(stops_fts) VALUES('rebuild');");
        }
      })();
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[GtfsSqliteStore] refreshMetadataInPlace failed: ${msg}`);
      return false;
    }
  }

  getMeta(feedId: string): {
    url?: string;
    savedAt: number;
    agencyTimezone: string;
    stopTimesReady: boolean;
    needsHeal: boolean;
  } | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const rows = this.getStmt(entry, 'meta_all', 'SELECT key, value FROM meta').all() as Array<{
        key: string;
        value: string;
      }>;
      const map = new Map(rows.map((r) => [r.key, r.value]));
      return {
        url: map.get('url'),
        savedAt: Number(map.get('savedAt') || 0),
        agencyTimezone: map.get('agencyTimezone') || 'Europe/Rome',
        stopTimesReady: entry.stopTimesReady,
        needsHeal: entry.needsStopTimesHeal,
      };
    } catch {
      return null;
    }
  }

  queryStopsInBBox(
    feedId: string,
    minLat: number,
    maxLat: number,
    minLon: number,
    maxLon: number,
  ): SqliteStopRow[] | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      type RawStop = {
        stop_id: string;
        code: string | null;
        name: string;
        desc_text: string | null;
        lat: number;
        lon: number;
        location_type: number | null;
        parent_station: string | null;
        is_metro: number;
        route_types: string | null;
      };
      const rows = entry.hasRtree
        ? (this.getStmt(
            entry,
            'stops_bbox_rtree',
            `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro, m.route_types
             FROM stops_rtree r
             JOIN stops s ON s.rowid = r.id
             LEFT JOIN stop_modes m ON m.stop_id = s.stop_id
             WHERE r.max_lat >= ? AND r.min_lat <= ? AND r.max_lon >= ? AND r.min_lon <= ?`,
          ).all(minLat, maxLat, minLon, maxLon) as RawStop[])
        : (this.getStmt(
            entry,
            'stops_bbox_btree',
            `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro, m.route_types
             FROM stops s
             LEFT JOIN stop_modes m ON m.stop_id = s.stop_id
             WHERE s.lat BETWEEN ? AND ? AND s.lon BETWEEN ? AND ?`,
          ).all(minLat, maxLat, minLon, maxLon) as RawStop[]);

      return rows.map((r) => {
        const routeTypes = r.route_types
          ? r.route_types
              .split(',')
              .map((v) => Number.parseInt(v, 10))
              .filter((n) => Number.isFinite(n))
          : undefined;
        return {
          stopId: r.stop_id,
          isMetro: r.is_metro === 1,
          routeTypes: routeTypes && routeTypes.length > 0 ? routeTypes : undefined,
          meta: {
            name: r.name,
            code: r.code ?? undefined,
            desc: r.desc_text ?? undefined,
            lat: r.lat,
            lon: r.lon,
            locationType: r.location_type ?? undefined,
            parentStation: r.parent_station ?? undefined,
          },
        };
      });
    } catch {
      return null;
    }
  }

  updateMetroStops(feedId: string, metroStopIds: Set<string>): void {
    if (!this.enabled || metroStopIds.size === 0) return;
    const key = this.getStorageKey(feedId);
    const entry = this.getEntry(feedId, undefined, true);
    if (!entry) return;
    try {
      const stmt = this.getStmt(
        entry,
        'mark_stop_metro',
        'UPDATE stops SET is_metro = 1 WHERE stop_id = ? AND is_metro = 0',
      );
      entry.db.transaction(() => {
        for (const sid of metroStopIds) {
          stmt.run(sid);
        }
      })();
      try {
        entry.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {
        // Non-fatal
      }
      if (
        !this.inFlightStopTimes.has(`${key}:normal`) &&
        !this.inFlightStopTimes.has(`${key}:force`)
      ) {
        this.closeDbByKey(key);
      }
    } catch {
      // Non-fatal: in-memory overrides still apply
    }
  }

  getStop(feedId: string, stopId: string): SqliteStopRow | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const r = this.getStmt(
        entry,
        'stop_by_id',
        'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE stop_id = ?',
      ).get(stopId) as
        | {
            stop_id: string;
            code: string | null;
            name: string;
            desc_text: string | null;
            lat: number;
            lon: number;
            location_type: number | null;
            parent_station: string | null;
            is_metro: number;
          }
        | undefined;
      if (!r) return null;
      return {
        stopId: r.stop_id,
        isMetro: r.is_metro === 1,
        meta: {
          name: r.name,
          code: r.code ?? undefined,
          desc: r.desc_text ?? undefined,
          lat: r.lat,
          lon: r.lon,
          locationType: r.location_type ?? undefined,
          parentStation: r.parent_station ?? undefined,
        },
      };
    } catch {
      return null;
    }
  }

  getStopsByIds(feedId: string, stopIds: string[]): Map<string, GtfsStopMeta> | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    const out = new Map<string, GtfsStopMeta>();
    if (stopIds.length === 0) return out;
    try {
      const CHUNK = 400;
      for (let i = 0; i < stopIds.length; i += CHUNK) {
        const chunk = stopIds.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(',');
        const stmt = entry.db.prepare(
          `SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station
           FROM stops
           WHERE stop_id IN (${placeholders})`,
        );
        const rows = stmt.all(...chunk) as Array<{
          stop_id: string;
          code: string | null;
          name: string;
          desc_text: string | null;
          lat: number;
          lon: number;
          location_type: number | null;
          parent_station: string | null;
        }>;
        for (const r of rows) {
          out.set(r.stop_id, {
            name: r.name,
            code: r.code ?? undefined,
            desc: r.desc_text ?? undefined,
            lat: r.lat,
            lon: r.lon,
            locationType: r.location_type ?? undefined,
            parentStation: r.parent_station ?? undefined,
          });
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  getTripContext(
    feedId: string,
    tripId: string,
    rawRouteId: string,
    shortUpper: string,
    dirId: number,
    tuRoute: string,
  ): SqliteTripContext | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const tzRow = this.getStmt(
        entry,
        'meta_tz',
        "SELECT value FROM meta WHERE key = 'agencyTimezone'",
      ).get() as { value?: string } | undefined;
      const agencyTimezone = tzRow?.value || 'Europe/Rome';

      type TripRow = {
        trip_id: string;
        route_id: string;
        service_id: string | null;
        headsign: string;
        direction_id: number;
        shape_id: string;
      };

      let tripRow: TripRow | undefined;
      let matchedExactTrip = false;

      if (tripId) {
        tripRow = this.getStmt(
          entry,
          'trip_by_id',
          'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE trip_id = ?',
        ).get(tripId) as TripRow | undefined;
        if (tripRow) matchedExactTrip = true;
      }

      const strippedRouteId =
        rawRouteId.endsWith('U') && rawRouteId.length > 1 ? rawRouteId.slice(0, -1) : rawRouteId;
      const strippedShort =
        shortUpper.endsWith('U') && shortUpper.length > 1 ? shortUpper.slice(0, -1) : shortUpper;

      if (!tripRow) {
        const findByRouteDir = this.getStmt(
          entry,
          'trip_by_route_dir',
          'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE route_id = ? AND direction_id = ? LIMIT 1',
        );
        const findByRoute = this.getStmt(
          entry,
          'trip_by_route',
          'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE route_id = ? LIMIT 1',
        );
        const routeCandidates = [rawRouteId, strippedRouteId, tuRoute].filter(Boolean);
        for (const rc of routeCandidates) {
          tripRow =
            (findByRouteDir.get(rc, dirId) as TripRow | undefined) ??
            (findByRoute.get(rc) as TripRow | undefined);
          if (tripRow) break;
        }
        if (!tripRow) {
          const shortCandidates = [shortUpper, strippedShort].filter(Boolean);
          const findRouteByShort = this.getStmt(
            entry,
            'route_by_short_upper',
            'SELECT route_id FROM routes WHERE short_upper = ? LIMIT 1',
          );
          for (const sc of shortCandidates) {
            const rr = findRouteByShort.get(sc) as { route_id: string } | undefined;
            if (rr) {
              tripRow =
                (findByRouteDir.get(rr.route_id, dirId) as TripRow | undefined) ??
                (findByRoute.get(rr.route_id) as TripRow | undefined);
              if (tripRow) break;
            }
          }
        }
      }

      const effectiveRouteId = tripRow?.route_id || tuRoute || rawRouteId;
      let routeMeta: GtfsRouteMeta | undefined;
      if (effectiveRouteId) {
        const r = this.getStmt(
          entry,
          'route_by_id',
          'SELECT short_name, long_name, route_type FROM routes WHERE route_id = ?',
        ).get(effectiveRouteId) as
          | { short_name: string; long_name: string; route_type: number | null }
          | undefined;
        if (r) {
          routeMeta = {
            shortName: r.short_name,
            longName: r.long_name,
            routeType: r.route_type ?? undefined,
          };
        }
      }

      const shape: Array<[number, number]> = [];
      if (tripRow?.shape_id) {
        const sRow = this.getStmt(
          entry,
          'shape_by_id',
          'SELECT coords FROM shapes WHERE shape_id = ?',
        ).get(tripRow.shape_id) as { coords: Buffer | Uint8Array } | undefined;
        if (sRow?.coords) {
          const floats = toAlignedFloat32Array(sRow.coords);
          for (let i = 0; i < floats.length; i += 2) {
            shape.push([floats[i], floats[i + 1]]);
          }
        }
      }

      return {
        tripId: tripRow?.trip_id,
        matchedExactTrip,
        tripMeta: tripRow
          ? {
              routeId: tripRow.route_id,
              serviceId: tripRow.service_id ?? undefined,
              headsign: tripRow.headsign,
              directionId: tripRow.direction_id,
              shapeId: tripRow.shape_id,
            }
          : undefined,
        routeMeta,
        shape,
        agencyTimezone,
      };
    } catch {
      return null;
    }
  }

  getTripStopTimes(feedId: string, tripId: string): SqliteStopTimeRow[] | null {
    const entry = this.getEntry(feedId);
    if (!entry || !entry.stopTimesReady) return null;
    try {

      if (entry.stopTimesVersion === 2) {
        const patRow = this.getStmt(
          entry,
          'st_v2_by_trip',
          `SELECT tp.start_sec, p.stop_rids, p.seqs, p.deltas
           FROM trips t
           JOIN st_trip_patterns tp ON tp.trip_rid = t.rowid
           JOIN st_patterns p ON p.pattern_id = tp.pattern_id
           WHERE t.trip_id = ?`,
        ).get(tripId) as
          | {
              start_sec: number;
              stop_rids: Buffer | Uint8Array;
              seqs: Buffer | Uint8Array;
              deltas: Buffer | Uint8Array;
            }
          | undefined;
        if (!patRow) return [];
        const stopRids = toAlignedInt32Array(patRow.stop_rids);
        const seqs = toAlignedInt32Array(patRow.seqs);
        const deltas = toAlignedInt32Array(patRow.deltas);
        const stopIdStmt = this.getStmt(entry, 'stop_id_by_rid', 'SELECT stop_id FROM stops WHERE rowid = ?');
        const out: SqliteStopTimeRow[] = [];
        for (let i = 0; i < stopRids.length; i++) {
          const sRow = stopIdStmt.get(stopRids[i]) as { stop_id: string } | undefined;
          if (!sRow) continue;
          const d = deltas[i];
          out.push({
            stopId: sRow.stop_id,
            sequence: seqs[i],
            arrivalSec: d === MISSING_SEC_SENTINEL ? undefined : patRow.start_sec + d,
          });
        }
        return out;
      }

      const rows = this.getStmt(
        entry,
        'st_by_trip',
        'SELECT stop_id, seq, arrival_sec FROM stop_times WHERE trip_id = ? ORDER BY seq ASC',
      ).all(tripId) as Array<{ stop_id: string; seq: number; arrival_sec: number | null }>;
      return rows.map((r) => ({
        stopId: r.stop_id,
        sequence: r.seq,
        arrivalSec: r.arrival_sec ?? undefined,
      }));
    } catch {
      return null;
    }
  }

  getBatchTripStopTimes(
    feedId: string,
    tripIds: Set<string>,
  ): Map<string, SqliteStopTimeRow[]> | null {
    const entry = this.getEntry(feedId);
    if (!entry || !entry.stopTimesReady || tripIds.size === 0) return null;
    const out = new Map<string, SqliteStopTimeRow[]>();
    if (entry.stopTimesVersion !== 2) {
      for (const tid of tripIds) {
        const rows = this.getTripStopTimes(feedId, tid);
        if (rows && rows.length > 0) out.set(tid, rows);
      }
      return out;
    }

    try {
      const idsArr = Array.from(tripIds);
      const CHUNK = 500;
      const decodedTrips: Array<{
        tripId: string;
        startSec: number;
        stopRids: Int32Array;
        seqs: Int32Array;
        deltas: Int32Array;
      }> = [];
      const patCache = new Map<number, { stopRids: Int32Array; seqs: Int32Array; deltas: Int32Array }>();
      const neededStopRids = new Set<number>();

      for (let i = 0; i < idsArr.length; i += CHUNK) {
        const chunk = idsArr.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(',');
        const stmt = entry.db.prepare(
          `SELECT t.trip_id, tp.pattern_id, tp.start_sec, p.stop_rids, p.seqs, p.deltas
           FROM trips t
           JOIN st_trip_patterns tp ON tp.trip_rid = t.rowid
           JOIN st_patterns p ON p.pattern_id = tp.pattern_id
           WHERE t.trip_id IN (${placeholders})`,
        );
        const rows = stmt.all(...chunk) as Array<{
          trip_id: string;
          pattern_id: number;
          start_sec: number;
          stop_rids: Buffer | Uint8Array;
          seqs: Buffer | Uint8Array;
          deltas: Buffer | Uint8Array;
        }>;
        for (const r of rows) {
          let pat = patCache.get(r.pattern_id);
          if (!pat) {
            pat = {
              stopRids: toAlignedInt32Array(r.stop_rids),
              seqs: toAlignedInt32Array(r.seqs),
              deltas: toAlignedInt32Array(r.deltas),
            };
            patCache.set(r.pattern_id, pat);
            for (let k = 0; k < pat.stopRids.length; k++) {
              neededStopRids.add(pat.stopRids[k]);
            }
          }
          decodedTrips.push({
            tripId: r.trip_id,
            startSec: r.start_sec,
            stopRids: pat.stopRids,
            seqs: pat.seqs,
            deltas: pat.deltas,
          });
        }
      }

      const stopIdByRid = new Map<number, string>();
      if (neededStopRids.size > 0) {
        const ridArr = Array.from(neededStopRids);
        for (let i = 0; i < ridArr.length; i += CHUNK) {
          const chunk = ridArr.slice(i, i + CHUNK);
          const placeholders = chunk.map(() => '?').join(',');
          const sRows = entry.db
            .prepare(`SELECT rowid, stop_id FROM stops WHERE rowid IN (${placeholders})`)
            .all(...chunk) as Array<{ rowid: number; stop_id: string }>;
          for (const sr of sRows) {
            stopIdByRid.set(sr.rowid, sr.stop_id);
          }
        }
      }

      for (const dt of decodedTrips) {
        const arr: SqliteStopTimeRow[] = [];
        for (let k = 0; k < dt.stopRids.length; k++) {
          const sid = stopIdByRid.get(dt.stopRids[k]);
          if (!sid) continue;
          const d = dt.deltas[k];
          arr.push({
            stopId: sid,
            sequence: dt.seqs[k],
            arrivalSec: d === MISSING_SEC_SENTINEL ? undefined : dt.startSec + d,
          });
        }
        if (arr.length > 0) out.set(dt.tripId, arr);
      }
      return out;
    } catch {
      return null;
    }
  }

  getStopsArrivals(
    feedId: string,
    stopIds: Set<string>,
  ): Map<string, Map<string, SqliteStopArrivalRow>> | null {
    const entry = this.getEntry(feedId);
    if (!entry || stopIds.size === 0 || !entry.stopTimesReady) return null;
    try {

      const out = new Map<string, Map<string, SqliteStopArrivalRow>>();
      if (entry.stopTimesVersion === 2) {
        const stopRidStmt = this.getStmt(entry, 'stop_rid_by_id', 'SELECT rowid FROM stops WHERE stop_id = ?');
        const stmt = this.getStmt(
          entry,
          'st_v2_by_stop',
          `SELECT t.trip_id, ps.seq,
                  CASE WHEN ps.delta_sec IS NULL THEN NULL ELSE tp.start_sec + ps.delta_sec END AS arrival_sec
           FROM st_pattern_stops ps
           JOIN st_trip_patterns tp ON tp.pattern_id = ps.pattern_id
           JOIN trips t ON t.rowid = tp.trip_rid
           WHERE ps.stop_rid = ?`,
        );
        for (const sid of stopIds) {
          const map = new Map<string, SqliteStopArrivalRow>();
          const sRow = stopRidStmt.get(sid) as { rowid: number } | undefined;
          if (sRow) {
            const rows = stmt.all(sRow.rowid) as Array<{
              trip_id: string;
              seq: number;
              arrival_sec: number | null;
            }>;
            for (const r of rows) {
              if (r.arrival_sec === null || map.has(r.trip_id)) continue;
              map.set(r.trip_id, { sec: r.arrival_sec, sequence: r.seq });
            }
          }
          out.set(sid, map);
        }
        return out;
      }

      const stmt = this.getStmt(
        entry,
        'st_by_stop',
        'SELECT trip_id, seq, arrival_sec FROM stop_times WHERE stop_id = ?',
      );
      for (const sid of stopIds) {
        const map = new Map<string, SqliteStopArrivalRow>();
        const rows = stmt.all(sid) as Array<{
          trip_id: string;
          seq: number;
          arrival_sec: number | null;
        }>;
        for (const r of rows) {
          if (r.arrival_sec === null || map.has(r.trip_id)) continue;
          map.set(r.trip_id, { sec: r.arrival_sec, sequence: r.seq });
        }
        out.set(sid, map);
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Batched, time-windowed stop departures query joined with trip & route metadata.
   * Uses `idx_stp_pat_time(pattern_id, start_sec, end_sec)` on v2 databases so routing
   * never scans the full 24h day or executes N+1 `trips`/`routes` lookups.
   */
  getWindowStopDepartures(
    feedId: string,
    stopIds: Set<string>,
    minSec: number,
    maxSec: number,
  ): Map<string, SqliteWindowStopDeparture[]> | null {
    const entry = this.getEntry(feedId);
    if (!entry || stopIds.size === 0 || !entry.stopTimesReady) return null;
    if (maxSec < minSec) {
      const empty = new Map<string, SqliteWindowStopDeparture[]>();
      for (const sid of stopIds) empty.set(sid, []);
      return empty;
    }

    try {
      const out = new Map<string, SqliteWindowStopDeparture[]>();
      const seenPerStop = new Map<string, Set<string>>();
      for (const sid of stopIds) {
        out.set(sid, []);
        seenPerStop.set(sid, new Set<string>());
      }
      const idsArr = Array.from(stopIds);
      const CHUNK = 200;

      if (entry.stopTimesVersion === 2) {
        for (let i = 0; i < idsArr.length; i += CHUNK) {
          const chunk = idsArr.slice(i, i + CHUNK);
          const placeholders = chunk.map(() => '?').join(',');
          const rows = entry.db
            .prepare(
              `SELECT s.stop_id, t.trip_id, ps.seq,
                      tp.start_sec + ps.delta_sec AS arrival_sec,
                      t.route_id, t.service_id, t.headsign, t.shape_id,
                      r.short_name, r.long_name, r.route_type
               FROM stops s
               JOIN st_pattern_stops ps ON ps.stop_rid = s.rowid
               JOIN st_trip_patterns tp
                 ON tp.pattern_id = ps.pattern_id
                AND tp.start_sec >= (? - ps.delta_sec)
                AND tp.start_sec <= (? - ps.delta_sec)
               JOIN trips t ON t.rowid = tp.trip_rid
               LEFT JOIN routes r ON r.route_id = t.route_id
               WHERE s.stop_id IN (${placeholders})
                 AND ps.delta_sec IS NOT NULL`,
            )
            .all(minSec, maxSec, ...chunk) as Array<{
            stop_id: string;
            trip_id: string;
            seq: number;
            arrival_sec: number;
            route_id: string;
            service_id: string | null;
            headsign: string;
            shape_id: string;
            short_name: string | null;
            long_name: string | null;
            route_type: number | null;
          }>;
          for (const r of rows) {
            const seen = seenPerStop.get(r.stop_id);
            const list = out.get(r.stop_id);
            if (!seen || !list || seen.has(r.trip_id)) continue;
            seen.add(r.trip_id);
            list.push({
              stopId: r.stop_id,
              tripId: r.trip_id,
              sec: r.arrival_sec,
              seq: r.seq,
              routeId: r.route_id,
              serviceId: r.service_id ?? undefined,
              headsign: r.headsign || '',
              shapeId: r.shape_id || '',
              shortName: r.short_name ?? r.route_id,
              longName: r.long_name ?? '',
              routeType: r.route_type ?? undefined,
            });
          }
        }
        return out;
      }

      for (let i = 0; i < idsArr.length; i += CHUNK) {
        const chunk = idsArr.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(',');
        const rows = entry.db
          .prepare(
            `SELECT st.stop_id, st.trip_id, st.seq, st.arrival_sec,
                    t.route_id, t.service_id, t.headsign, t.shape_id,
                    r.short_name, r.long_name, r.route_type
             FROM stop_times st
             JOIN trips t ON t.trip_id = st.trip_id
             LEFT JOIN routes r ON r.route_id = t.route_id
             WHERE st.stop_id IN (${placeholders})
               AND st.arrival_sec >= ?
               AND st.arrival_sec <= ?`,
          )
          .all(...chunk, minSec, maxSec) as Array<{
          stop_id: string;
          trip_id: string;
          seq: number;
          arrival_sec: number;
          route_id: string;
          service_id: string | null;
          headsign: string;
          shape_id: string;
          short_name: string | null;
          long_name: string | null;
          route_type: number | null;
        }>;
        for (const r of rows) {
          const seen = seenPerStop.get(r.stop_id);
          const list = out.get(r.stop_id);
          if (!seen || !list || seen.has(r.trip_id)) continue;
          seen.add(r.trip_id);
          list.push({
            stopId: r.stop_id,
            tripId: r.trip_id,
            sec: r.arrival_sec,
            seq: r.seq,
            routeId: r.route_id,
            serviceId: r.service_id ?? undefined,
            headsign: r.headsign || '',
            shapeId: r.shape_id || '',
            shortName: r.short_name ?? r.route_id,
            longName: r.long_name ?? '',
            routeType: r.route_type ?? undefined,
          });
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Resolves all distinct direction polylines for a transit line directly from SQLite.
   */
  getLineShapes(
    feedId: string,
    line: string,
  ): Array<{ directionId: number; headsign?: string; shape: Array<[number, number]> }> | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    const target = line.trim().toUpperCase();
    if (!target) return null;
    const stripped = target.endsWith('U') && target.length > 1 ? target.slice(0, -1) : target;

    try {
      const routeRows = this.getStmt(
        entry,
        'line_shapes_routes',
        `SELECT route_id FROM routes
         WHERE short_upper = ? OR UPPER(route_id) = ?
            OR short_upper = ? OR UPPER(route_id) = ?
         LIMIT 8`,
      ).all(target, target, stripped, stripped) as Array<{ route_id: string }>;

      if (routeRows.length === 0) return null;
      const routeIds = routeRows.map((r) => r.route_id);
      const placeholders = routeIds.map(() => '?').join(',');
      const tripRows = entry.db
        .prepare(
          `SELECT DISTINCT direction_id, headsign, shape_id
           FROM trips
           WHERE route_id IN (${placeholders})
             AND shape_id IS NOT NULL AND shape_id != ''
           LIMIT 40`,
        )
        .all(...routeIds) as Array<{
        direction_id: number | null;
        headsign: string | null;
        shape_id: string;
      }>;

      if (tripRows.length === 0) return null;

      const shapeStmt = this.getStmt(
        entry,
        'line_shape_coords',
        'SELECT coords FROM shapes WHERE shape_id = ?',
      );

      const bestByDir = new Map<
        number,
        { directionId: number; headsign?: string; shape: Array<[number, number]> }
      >();
      const shapeCache = new Map<string, Array<[number, number]>>();

      for (const tr of tripRows) {
        const dir = typeof tr.direction_id === 'number' ? tr.direction_id : 0;
        let coords = shapeCache.get(tr.shape_id);
        if (!coords) {
          const shapeRow = shapeStmt.get(tr.shape_id) as { coords: Buffer | Uint8Array } | undefined;
          if (!shapeRow?.coords) continue;
          const flat = toAlignedFloat32Array(shapeRow.coords);
          if (flat.length < 4) continue;
          coords = [];
          for (let i = 0; i + 1 < flat.length; i += 2) {
            coords.push([flat[i], flat[i + 1]]);
          }
          shapeCache.set(tr.shape_id, coords);
        }
        const prev = bestByDir.get(dir);
        if (!prev || coords.length > prev.shape.length) {
          bestByDir.set(dir, {
            directionId: dir,
            headsign: tr.headsign?.trim() || undefined,
            shape: coords,
          });
        }
      }

      const out = Array.from(bestByDir.values()).sort(
        (a, b) => a.directionId - b.directionId,
      );
      return out.length > 0 ? out : null;
    } catch {
      return null;
    }
  }

  /**
   * Resolves a line/route polyline directly from SQLite (`routes` + `trips` + `shapes`),
   * because lazy SQLite index views leave `routeFallbackTrips` empty.
   */
  getLineShape(feedId: string, line: string): Array<[number, number]> | null {
    const shapes = this.getLineShapes(feedId, line);
    if (!shapes || shapes.length === 0) return null;
    let best = shapes[0].shape;
    for (let i = 1; i < shapes.length; i++) {
      if (shapes[i].shape.length > best.length) best = shapes[i].shape;
    }
    return best;
  }

  /**
   * Indexed lookup of trips belonging to a specific set of route_ids (avoids full table scan).
   */
  getTripsByRouteIds(
    feedId: string,
    routeIds: Set<string>,
  ): Array<[string, GtfsTripMeta]> | null {
    if (routeIds.size === 0) return [];
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    const idsArr = Array.from(routeIds);
    const CHUNK = 500;
    const out: Array<[string, GtfsTripMeta]> = [];
    try {
      for (let i = 0; i < idsArr.length; i += CHUNK) {
        const chunk = idsArr.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(',');
        const rows = entry.db
          .prepare(
            `SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE route_id IN (${placeholders})`,
          )
          .all(...chunk) as Array<{
          trip_id: string;
          route_id: string;
          service_id: string | null;
          headsign: string;
          direction_id: number;
          shape_id: string;
        }>;
        for (const r of rows) {
          out.push([
            r.trip_id,
            {
              routeId: r.route_id,
              serviceId: r.service_id ?? undefined,
              headsign: r.headsign,
              directionId: r.direction_id,
              shapeId: r.shape_id,
            },
          ]);
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Batch lookup of lightweight trip metadata (never decodes shape BLOBs).
   */
  getBatchTripMeta(
    feedId: string,
    tripIds: string[],
  ): Map<string, { routeId: string; serviceId?: string; headsign?: string }> {
    const out = new Map<string, { routeId: string; serviceId?: string; headsign?: string }>();
    if (tripIds.length === 0) return out;
    const entry = this.getEntry(feedId);
    if (!entry) return out;
    const CHUNK = 500;
    try {
      for (let i = 0; i < tripIds.length; i += CHUNK) {
        const chunk = tripIds.slice(i, i + CHUNK);
        const placeholders = chunk.map(() => '?').join(',');
        const stmt =
          chunk.length === CHUNK
            ? this.getStmt(
                entry,
                'trips_meta_batch_500',
                `SELECT trip_id, route_id, service_id, headsign FROM trips WHERE trip_id IN (${placeholders})`,
              )
            : entry.db.prepare(
                `SELECT trip_id, route_id, service_id, headsign FROM trips WHERE trip_id IN (${placeholders})`,
              );
        const rows = stmt.all(...chunk) as Array<{
          trip_id: string;
          route_id: string;
          service_id: string | null;
          headsign: string | null;
        }>;
        for (const r of rows) {
          out.set(r.trip_id, {
            routeId: r.route_id,
            serviceId: r.service_id ?? undefined,
            headsign: r.headsign ?? undefined,
          });
        }
      }
    } catch {
      // Non-fatal: caller treats missing entries as skipped
    }
    return out;
  }

  /**
   * Returns all routes in a feed SQLite DB (used by windowed ScheduleWorker B4).
   */
  getFeedRoutes(feedId: string): Map<string, GtfsRouteMeta> | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const rows = this.getStmt(
        entry,
        'routes_all',
        'SELECT route_id, short_name, long_name, route_type FROM routes',
      ).all() as Array<{
        route_id: string;
        short_name: string;
        long_name: string;
        route_type: number | null;
      }>;
      const out = new Map<string, GtfsRouteMeta>();
      for (const r of rows) {
        out.set(r.route_id, {
          shortName: r.short_name,
          longName: r.long_name,
          routeType: r.route_type ?? undefined,
        });
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Returns active service IDs for a date, falling back to holiday-aware weekday
   * matching across `services` (latest end_date band) and `service_exceptions`
   * when static feeds have holiday exclusions or expired calendar dates.
   * Returns null only when no usable services exist at all.
   */
  getActiveServiceIdsWithWeekdayFallback(
    feedId: string,
    yyyymmdd: string,
    weekdayIdx: number,
  ): Set<string> | null {
    const strict = this.getActiveServiceIds(feedId, yyyymmdd, weekdayIdx);
    if (strict === null || strict.size > 0) return strict;
    const entry = this.getEntry(feedId);
    if (!entry) return null;

    const ITALIAN_HOLIDAYS = new Set([
      '0101', '0106', '0425', '0501', '0602', '0815', '1101', '1208', '1225', '1226',
    ]);
    const rawOrder = ITALIAN_HOLIDAYS.has(yyyymmdd.slice(4))
      ? [6, weekdayIdx, 0]
      : [weekdayIdx, 0, 6];
    const order = Array.from(new Set(rawOrder));
    const dayCols = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
    const toUtcMs = (d: string): number =>
      Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
    const targetMs = toUtcMs(yyyymmdd);
    const toDateStr = (ms: number): string => {
      const dt = new Date(ms);
      return `${dt.getUTCFullYear()}${String(dt.getUTCMonth() + 1).padStart(2, '0')}${String(dt.getUTCDate()).padStart(2, '0')}`;
    };

    try {
      for (const wd of order) {
        const dayCol = dayCols[wd] || 'mon';
        const maxRow = this.getStmt(
          entry,
          `svc_max_end_${dayCol}`,
          `SELECT MAX(end_date) AS max_end FROM services WHERE ${dayCol} = 1`,
        ).get() as { max_end: string | null } | undefined;
        if (maxRow?.max_end) {
          const bandFloor = toDateStr(toUtcMs(maxRow.max_end) - 14 * 86_400_000);
          const rows = this.getStmt(
            entry,
            `svc_weekday_band_${dayCol}`,
            `SELECT service_id FROM services WHERE ${dayCol} = 1 AND end_date >= ?`,
          ).all(bandFloor) as Array<{ service_id: string }>;
          if (rows.length > 0) {
            const out = new Set<string>();
            for (const r of rows) out.add(r.service_id);
            return out;
          }
        }
      }
    } catch {
      // fall through to service_exceptions
    }

    try {
      const excDates = this.getStmt(
        entry,
        'se_distinct_exc1_dates',
        'SELECT DISTINCT date FROM service_exceptions WHERE exception_type = 1',
      ).all() as Array<{ date: string }>;
      if (excDates.length > 0) {
        const pickNearestDate = (targetWd: number | null): string | null => {
          let best: string | null = null;
          let bestDiff = Infinity;
          for (const row of excDates) {
            const dMs = toUtcMs(row.date);
            if (!Number.isFinite(dMs)) continue;
            if (targetWd !== null) {
              const wd = (new Date(dMs).getUTCDay() + 6) % 7;
              if (wd !== targetWd) continue;
            }
            const diff = Math.abs(dMs - targetMs);
            if (diff < bestDiff) {
              bestDiff = diff;
              best = row.date;
            }
          }
          return best;
        };

        let chosenDate: string | null = null;
        for (const wd of order) {
          chosenDate = pickNearestDate(wd);
          if (chosenDate) break;
        }
        if (!chosenDate) chosenDate = pickNearestDate(null);
        if (chosenDate) {
          const svcRows = this.getStmt(
            entry,
            'se_exc1_by_date',
            'SELECT service_id FROM service_exceptions WHERE date = ? AND exception_type = 1',
          ).all(chosenDate) as Array<{ service_id: string }>;
          if (svcRows.length > 0) {
            const out = new Set<string>();
            for (const r of svcRows) out.add(r.service_id);
            return out;
          }
        }
      }
    } catch {
      // fall through to null
    }

    return null;
  }

  /**
   * Returns stop_id -> highest-priority VehicleType overrides directly from SQLite `stop_modes`
   * without scanning `stop_times.txt` in RAM.
   */
  getStopTypeOverridesFromModes(
    feedId: string,
    mapRouteType: (rt: number) => 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus' | undefined,
    isMetroOnlyFeed = false,
  ): Map<string, 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus'> | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const modePriority: Record<string, number> = {
        metro: 0,
        tram: 1,
        train: 2,
        bus: 3,
        ship: 4,
        aircraft: 5,
      };
      const rows = this.getStmt(
        entry,
        'stop_modes_all',
        'SELECT m.stop_id, m.route_types, s.parent_station FROM stop_modes m JOIN stops s ON s.stop_id = m.stop_id',
      ).all() as Array<{ stop_id: string; route_types: string; parent_station: string | null }>;
      const out = new Map<string, 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus'>();
      for (const r of rows) {
        let best: 'aircraft' | 'ship' | 'train' | 'metro' | 'tram' | 'bus' | undefined;
        for (const rawRt of r.route_types.split(',')) {
          const rt = Number.parseInt(rawRt, 10);
          if (!Number.isFinite(rt)) continue;
          const mapped = mapRouteType(rt);
          if (!mapped) continue;
          if (!best || (modePriority[mapped] ?? 9) < (modePriority[best] ?? 9)) best = mapped;
        }
        if (!best) continue;
        out.set(r.stop_id, best);
        if (!isMetroOnlyFeed && r.parent_station && r.parent_station !== r.stop_id) {
          const prev = out.get(r.parent_station);
          if (!prev || (modePriority[best] ?? 9) < (modePriority[prev] ?? 9)) {
            out.set(r.parent_station, best);
          }
        }
      }
      return out;
    } catch {
      return null;
    }
  }

  /**
   * Queries ONLY trips whose active time range overlaps `[minSec, maxSec]` (plus optional
   * post-midnight shift), keeping ScheduleWorker RAM at ~2-4 MB instead of 30-60 MB.
   */
  getScheduledTripsInWindow(
    feedId: string,
    activeServiceIds: Set<string>,
    windows: Array<[number, number]>,
    allowedRouteIds?: Set<string>,
    maxTrips = 1_600,
  ): SqliteWindowTrip[] | null {
    const entry = this.getEntry(feedId);
    if (!entry || entry.stopTimesVersion !== 2 || windows.length === 0) return null;
    try {
      const readyRow = this.getStmt(
        entry,
        'meta_st_ready',
        "SELECT value FROM meta WHERE key = 'stopTimesReady'",
      ).get() as { value?: string } | undefined;
      if (readyRow?.value !== '1') return null;

      const whereTime = windows
        .map(() => '(tp.end_sec >= ? AND tp.start_sec <= ?)')
        .join(' OR ');
      const params: number[] = [];
      for (const [lo, hi] of windows) {
        params.push(Math.floor(lo), Math.ceil(hi));
      }

      const rawTrips = entry.db
        .prepare(
          `SELECT t.trip_id, t.route_id, t.service_id, t.headsign, t.direction_id, t.shape_id,
                  tp.pattern_id, tp.start_sec, tp.end_sec
           FROM st_trip_patterns tp
           JOIN trips t ON t.rowid = tp.trip_rid
           WHERE ${whereTime}`,
        )
        .all(...params) as Array<{
        trip_id: string;
        route_id: string;
        service_id: string | null;
        headsign: string;
        direction_id: number;
        shape_id: string;
        pattern_id: number;
        start_sec: number;
        end_sec: number;
      }>;

      const patCache = new Map<
        number,
        { stopRids: Int32Array; deltas: Int32Array }
      >();
      const stopMetaCache = new Map<
        number,
        { stopId: string; code?: string; name: string; lat: number; lon: number } | null
      >();
      const patStmt = this.getStmt(
        entry,
        'pat_by_id',
        'SELECT stop_rids, deltas FROM st_patterns WHERE pattern_id = ?',
      );
      const stopByRidStmt = this.getStmt(
        entry,
        'stop_full_by_rid',
        'SELECT stop_id, code, name, lat, lon FROM stops WHERE rowid = ?',
      );

      const results: SqliteWindowTrip[] = [];
      for (let i = 0; i < rawTrips.length; i++) {
        if (results.length >= maxTrips) break;
        const t = rawTrips[i];
        if (activeServiceIds.size > 0 && t.service_id && !activeServiceIds.has(t.service_id)) {
          continue;
        }
        if (allowedRouteIds && !allowedRouteIds.has(t.route_id)) {
          continue;
        }
        let pat = patCache.get(t.pattern_id);
        if (!pat) {
          const pRow = patStmt.get(t.pattern_id) as
            | { stop_rids: Buffer | Uint8Array; deltas: Buffer | Uint8Array }
            | undefined;
          if (!pRow) continue;
          const stopRidsCopy = toAlignedInt32Array(pRow.stop_rids);
          const deltasCopy = toAlignedInt32Array(pRow.deltas);
          pat = { stopRids: stopRidsCopy, deltas: deltasCopy };
          patCache.set(t.pattern_id, pat);
        }
        const stopIds: string[] = [];
        const secsArr: number[] = [];
        const stopsMeta: Array<{ code?: string; name: string; lat: number; lon: number } | undefined> = [];
        for (let j = 0; j < pat.stopRids.length; j++) {
          const d = pat.deltas[j];
          if (d === MISSING_SEC_SENTINEL) continue;
          const sRid = pat.stopRids[j];
          let sm = stopMetaCache.get(sRid);
          if (sm === undefined) {
            const sr = stopByRidStmt.get(sRid) as
              | { stop_id: string; code: string | null; name: string; lat: number; lon: number }
              | undefined;
            sm = sr
              ? { stopId: sr.stop_id, code: sr.code ?? undefined, name: sr.name, lat: sr.lat, lon: sr.lon }
              : null;
            stopMetaCache.set(sRid, sm);
          }
          if (!sm) continue;
          stopIds.push(sm.stopId);
          secsArr.push(t.start_sec + d);
          stopsMeta.push({ code: sm.code, name: sm.name, lat: sm.lat, lon: sm.lon });
        }
        if (stopIds.length < 2) continue;
        results.push({
          tripId: t.trip_id,
          routeId: t.route_id,
          headsign: t.headsign,
          directionId: t.direction_id,
          shapeId: t.shape_id,
          startSec: t.start_sec,
          endSec: t.end_sec,
          stopIds,
          stopSecs: Int32Array.from(secsArr),
          stopsMeta,
        });
      }
      return results;
    } catch {
      return null;
    }
  }

  getActiveServiceIds(feedId: string, yyyymmdd: string, weekdayIdx: number): Set<string> | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const dayCols = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
      const dayCol = dayCols[weekdayIdx] || 'mon';
      const active = new Set<string>();

      const svcRows = this.getStmt(
        entry,
        `svc_active_${dayCol}`,
        `SELECT service_id FROM services WHERE ${dayCol} = 1 AND start_date <= ? AND end_date >= ?`,
      ).all(yyyymmdd, yyyymmdd) as Array<{ service_id: string }>;
      for (const r of svcRows) active.add(r.service_id);

      const excRows = this.getStmt(
        entry,
        'se_by_date',
        'SELECT service_id, exception_type FROM service_exceptions WHERE date = ?',
      ).all(yyyymmdd) as Array<{ service_id: string; exception_type: number }>;
      for (const e of excRows) {
        if (e.exception_type === 1) active.add(e.service_id);
        else if (e.exception_type === 2) active.delete(e.service_id);
      }
      return active;
    } catch {
      return null;
    }
  }

  searchStops(feedId: string, tokenOrQuery: string, rawLower: string, limit = 60): SqliteStopRow[] | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      type RawStop = {
        stop_id: string;
        code: string | null;
        name: string;
        desc_text: string | null;
        lat: number;
        lon: number;
        location_type: number | null;
        parent_station: string | null;
        is_metro: number;
        route_types?: string | null;
        bm25_rank?: number | null;
      };
      const modesJoin = entry.hasStopModes ? 'LEFT JOIN stop_modes m ON m.stop_id = s.stop_id' : '';
      const modesSelect = entry.hasStopModes ? ', m.route_types' : '';
      const rowMap = new Map<string, RawStop>();
      const ftsClean = tokenOrQuery
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
      const parts = ftsClean.split(/\s+/).filter(Boolean);

      if (entry.hasFts && parts.length > 0) {
        try {
          // 1. Exact AND prefix query ordered by FTS5 BM25 IDF relevance
          const ftsAndExpr = parts
            .map((part) => `"${part.replace(/"/g, '')}"*`)
            .join(' ');
          if (ftsAndExpr) {
            const ftsRows = this.getStmt(
              entry,
              entry.hasStopModes ? 'stops_search_fts_bm25_m' : 'stops_search_fts_bm25',
              `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro${modesSelect}, bm25(stops_fts) AS bm25_rank
               FROM stops_fts f
               JOIN stops s ON s.rowid = f.rowid
               ${modesJoin}
               WHERE stops_fts MATCH ?
               ORDER BY bm25_rank ASC
               LIMIT ?`,
            ).all(ftsAndExpr, limit) as RawStop[];
            for (const r of ftsRows) rowMap.set(r.stop_id, r);
          }

          // 2. For multi-token queries with sparse exact hits, run an OR query ranked by FTS5 BM25
          // so rare discriminative tokens naturally outweigh common words in any language (zero hardcoding).
          const orParts = parts.filter((p) => p.length >= 3);
          if (parts.length >= 2 && orParts.length >= 1 && rowMap.size < limit) {
            const ftsOrExpr = orParts
              .map((part) => `"${part.replace(/"/g, '')}"*`)
              .join(' OR ');
            const remaining = limit - rowMap.size;
            const orRows = this.getStmt(
              entry,
              entry.hasStopModes ? 'stops_search_fts_bm25_m' : 'stops_search_fts_bm25',
              `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro${modesSelect}, bm25(stops_fts) AS bm25_rank
               FROM stops_fts f
               JOIN stops s ON s.rowid = f.rowid
               ${modesJoin}
               WHERE stops_fts MATCH ?
               ORDER BY bm25_rank ASC
               LIMIT ?`,
            ).all(ftsOrExpr, remaining) as RawStop[];
            for (const r of orRows) {
              if (!rowMap.has(r.stop_id)) rowMap.set(r.stop_id, r);
            }
          }
        } catch {
          // Fall back to standard B-Tree / LIKE query
        }
      }

      if (rowMap.size < limit) {
        const remaining = limit - rowMap.size;
        const like = `%${tokenOrQuery.toLowerCase()}%`;
        const extraRows =
          rowMap.size > 0
            ? (this.getStmt(
                entry,
                entry.hasStopModes ? 'stops_search_exact_m' : 'stops_search_exact',
                `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro${modesSelect} FROM stops s ${modesJoin} WHERE LOWER(s.code) = ? OR LOWER(s.stop_id) = ? LIMIT ?`,
              ).all(rawLower, rawLower, remaining) as RawStop[])
            : (this.getStmt(
                entry,
                entry.hasStopModes ? 'stops_search_m' : 'stops_search',
                `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro${modesSelect} FROM stops s ${modesJoin} WHERE LOWER(s.name) LIKE ? OR LOWER(s.code) = ? OR LOWER(s.stop_id) = ? LIMIT ?`,
              ).all(like, rawLower, rawLower, limit) as RawStop[]);
        for (const r of extraRows) {
          if (!rowMap.has(r.stop_id)) rowMap.set(r.stop_id, r);
        }
      }

      // Apostrophe-insensitive + minor-typo fallback (e.g. "d'azeglio", "dazeglio", "d'azelio")
      if (rowMap.size === 0 && ftsClean.length >= 3) {
        const noSpace = ftsClean.toLowerCase().replace(/\s+/g, '');
        const fallbackRows = this.getStmt(
          entry,
          entry.hasStopModes ? 'stops_search_compact_m' : 'stops_search_compact',
          `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro${modesSelect} FROM stops s ${modesJoin} WHERE REPLACE(REPLACE(REPLACE(LOWER(s.name), '''', ''), '-', ''), ' ', '') LIKE ? LIMIT ?`,
        ).all(`%${noSpace}%`, limit) as RawStop[];
        for (const r of fallbackRows) {
          if (!rowMap.has(r.stop_id)) rowMap.set(r.stop_id, r);
        }

        if (rowMap.size === 0) {
          const mainTok = ftsClean
            .toLowerCase()
            .split(/\s+/)
            .sort((a, b) => b.length - a.length)[0];
          if (mainTok && mainTok.length >= 5) {
            const wild = `%${mainTok.slice(0, 3)}%${mainTok.slice(-2)}%`;
            const fuzzyRows = this.getStmt(
              entry,
              entry.hasStopModes ? 'stops_search_fuzzy_m' : 'stops_search_fuzzy',
              `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro${modesSelect} FROM stops s ${modesJoin} WHERE LOWER(s.name) LIKE ? LIMIT ?`,
            ).all(wild, limit) as RawStop[];
            for (const r of fuzzyRows) {
              if (!rowMap.has(r.stop_id)) rowMap.set(r.stop_id, r);
            }
          }
        }
      }

      return Array.from(rowMap.values())
        .slice(0, limit)
        .map((r) => {
          const routeTypes = r.route_types
            ? r.route_types
                .split(',')
                .map((x) => Number(x))
                .filter((n) => Number.isFinite(n))
            : undefined;
          return {
            stopId: r.stop_id,
            isMetro: r.is_metro === 1,
            ...(routeTypes && routeTypes.length > 0 ? { routeTypes } : {}),
            ...(typeof r.bm25_rank === 'number' && Number.isFinite(r.bm25_rank)
              ? { bm25Rank: r.bm25_rank }
              : {}),
            meta: {
              name: r.name,
              code: r.code ?? undefined,
              desc: r.desc_text ?? undefined,
              lat: r.lat,
              lon: r.lon,
              locationType: r.location_type ?? undefined,
              parentStation: r.parent_station ?? undefined,
            },
          };
        });
    } catch {
      return null;
    }
  }

  searchRoutes(
    feedId: string,
    token: string,
    includeAllIfCityMatch = false,
    limit = 40,
  ): Array<{ routeId: string; meta: GtfsRouteMeta }> | null {
    const entry = this.getEntry(feedId);
    if (!entry) return null;
    try {
      const upperTok = token.trim().toUpperCase();
      const lowerTok = token.trim().toLowerCase();
      const rows = includeAllIfCityMatch
        ? (this.getStmt(
            entry,
            'routes_all_lim',
            'SELECT route_id, short_name, long_name, route_type FROM routes LIMIT ?',
          ).all(limit) as Array<{
            route_id: string;
            short_name: string;
            long_name: string;
            route_type: number | null;
          }>)
        : (this.getStmt(
            entry,
            'routes_search_ranked',
            `SELECT route_id, short_name, long_name, route_type
             FROM routes
             WHERE short_upper LIKE ? OR LOWER(long_name) LIKE ?
             ORDER BY CASE
               WHEN short_upper = ? THEN 0
               WHEN short_upper LIKE ? THEN 1
               ELSE 2
             END, short_upper ASC
             LIMIT ?`,
          ).all(`%${upperTok}%`, `%${lowerTok}%`, upperTok, `${upperTok}%`, limit) as Array<{
            route_id: string;
            short_name: string;
            long_name: string;
            route_type: number | null;
          }>);
      return rows.map((r) => ({
        routeId: r.route_id,
        meta: {
          shortName: r.short_name,
          longName: r.long_name,
          routeType: r.route_type ?? undefined,
        },
      }));
    } catch {
      return null;
    }
  }

  /**
   * Fast A2 SQLite 2-transfer bridge: finds trips in a feed that connect any stop in
   * `fromStopIds` to any stop in `toStopIds` (board before alight) inside `[minSec, maxSec]`.
   * Runs purely on `st_pattern_stops` + `st_trip_patterns` (<15 ms, zero heap bloat).
   */
  findConnectingPatternTrips(
    feedId: string,
    fromStopIds: string[],
    toStopIds: string[],
    minSec: number,
    maxSec: number,
    activeServiceIds?: Set<string> | null,
    maxResults = 8,
  ): Array<{
    tripId: string;
    routeId: string;
    shortName: string;
    longName: string;
    routeType?: number;
    headsign: string;
    shapeId: string;
    boardStopId: string;
    boardSeq: number;
    boardSec: number;
    alightStopId: string;
    alightSeq: number;
    alightSec: number;
  }> {
    const entry = this.getEntry(feedId);
    if (!entry || entry.stopTimesVersion !== 2 || fromStopIds.length === 0 || toStopIds.length === 0) {
      return [];
    }
    try {
      const fSlice = fromStopIds.slice(0, 96);
      const tSlice = toStopIds.slice(0, 96);
      const stopRidStmt = this.getStmt(entry, 'stop_rid_by_id', 'SELECT rowid FROM stops WHERE stop_id = ?');
      const fromMap = new Map<number, string>();
      for (const sid of fSlice) {
        const r = stopRidStmt.get(sid) as { rowid: number } | undefined;
        if (r) fromMap.set(r.rowid, sid);
      }
      const toMap = new Map<number, string>();
      for (const sid of tSlice) {
        const r = stopRidStmt.get(sid) as { rowid: number } | undefined;
        if (r) toMap.set(r.rowid, sid);
      }
      if (fromMap.size === 0 || toMap.size === 0) return [];

      const fromRids = Array.from(fromMap.keys());
      const toRids = Array.from(toMap.keys());
      const fPh = fromRids.map(() => '?').join(',');
      const tPh = toRids.map(() => '?').join(',');

      const matchedPats = entry.db
        .prepare(
          `SELECT a.pattern_id, a.stop_rid AS from_rid, a.seq AS from_seq, a.delta_sec AS from_delta,
                  b.stop_rid AS to_rid, b.seq AS to_seq, b.delta_sec AS to_delta
           FROM st_pattern_stops a
           JOIN st_pattern_stops b ON b.pattern_id = a.pattern_id AND b.stop_idx > a.stop_idx
           WHERE a.stop_rid IN (${fPh}) AND b.stop_rid IN (${tPh})
             AND a.delta_sec IS NOT NULL AND b.delta_sec IS NOT NULL
           LIMIT 240`,
        )
        .all(...fromRids, ...toRids) as Array<{
        pattern_id: number;
        from_rid: number;
        from_seq: number;
        from_delta: number;
        to_rid: number;
        to_seq: number;
        to_delta: number;
      }>;
      if (matchedPats.length === 0) return [];

      const patIds = Array.from(new Set(matchedPats.map((p) => p.pattern_id)));
      const patPh = patIds.map(() => '?').join(',');
      const patToPairs = new Map<number, typeof matchedPats>();
      for (const p of matchedPats) {
        let list = patToPairs.get(p.pattern_id);
        if (!list) {
          list = [];
          patToPairs.set(p.pattern_id, list);
        }
        list.push(p);
      }

      const tripRows = entry.db
        .prepare(
          `SELECT tp.pattern_id, tp.start_sec, t.trip_id, t.route_id, t.service_id, t.headsign, t.shape_id,
                  r.short_name, r.long_name, r.route_type
           FROM st_trip_patterns tp
           JOIN trips t ON t.rowid = tp.trip_rid
           LEFT JOIN routes r ON r.route_id = t.route_id
           WHERE tp.pattern_id IN (${patPh}) AND tp.end_sec >= ? AND tp.start_sec <= ?
           ORDER BY tp.start_sec ASC
           LIMIT 360`,
        )
        .all(...patIds, Math.floor(minSec), Math.ceil(maxSec)) as Array<{
        pattern_id: number;
        start_sec: number;
        trip_id: string;
        route_id: string;
        service_id: string | null;
        headsign: string;
        shape_id: string;
        short_name: string | null;
        long_name: string | null;
        route_type: number | null;
      }>;

      const bestByPairRoute = new Map<
        string,
        {
          tripId: string;
          routeId: string;
          shortName: string;
          longName: string;
          routeType?: number;
          headsign: string;
          shapeId: string;
          boardStopId: string;
          boardSeq: number;
          boardSec: number;
          alightStopId: string;
          alightSeq: number;
          alightSec: number;
        }
      >();

      for (const tr of tripRows) {
        if (activeServiceIds && activeServiceIds.size > 0 && tr.service_id && !activeServiceIds.has(tr.service_id)) {
          continue;
        }
        const pairs = patToPairs.get(tr.pattern_id);
        if (!pairs) continue;
        for (const p of pairs) {
          const boardSec = tr.start_sec + p.from_delta;
          const alightSec = tr.start_sec + p.to_delta;
          if (boardSec < minSec || boardSec > maxSec || alightSec <= boardSec + 45) continue;
          const boardStopId = fromMap.get(p.from_rid);
          const alightStopId = toMap.get(p.to_rid);
          if (!boardStopId || !alightStopId || boardStopId === alightStopId) continue;
          const comboKey = `${boardStopId}|${alightStopId}|${tr.route_id}`;
          const prev = bestByPairRoute.get(comboKey);
          if (!prev || alightSec < prev.alightSec) {
            bestByPairRoute.set(comboKey, {
              tripId: tr.trip_id,
              routeId: tr.route_id,
              shortName: tr.short_name || tr.route_id,
              longName: tr.long_name || '',
              routeType: tr.route_type ?? undefined,
              headsign: tr.headsign,
              shapeId: tr.shape_id,
              boardStopId,
              boardSeq: p.from_seq,
              boardSec,
              alightStopId,
              alightSeq: p.to_seq,
              alightSec,
            });
          }
        }
      }

      return Array.from(bestByPairRoute.values())
        .sort((a, b) => a.alightSec - b.alightSec)
        .slice(0, maxResults);
    } catch {
      return [];
    }
  }

  /**
   * Returns a zero-bloat (~50 KB) CompactGtfsIndex-compatible view backed directly by SQLite
   * cached prepared statements + R-Tree spatial queries, allowing `computeStopArrivals` to run
   * 100% off disk without loading 100+ MB feeds into `staticCache` V8 heap.
   */
  createLazyIndexView(
    feedId: string,
    url?: string,
    nearCenter?: { lat: number; lon: number },
  ): CompactGtfsIndex | null {
    const entry = this.getEntry(feedId, url);
    if (!entry) return null;

    try {
      const tzRow = this.getStmt(
        entry,
        'meta_tz',
        "SELECT value FROM meta WHERE key = 'agencyTimezone'",
      ).get() as { value?: string } | undefined;
      const savedAtRow = this.getStmt(
        entry,
        'meta_saved_at',
        "SELECT value FROM meta WHERE key = 'savedAt'",
      ).get() as { value?: string } | undefined;
      const hasMetroRow = this.getStmt(
        entry,
        'meta_has_metro',
        "SELECT value FROM meta WHERE key = 'hasMetroRoutes'",
      ).get() as { value?: string } | undefined;
      const agencyTimezone = tzRow?.value || 'Europe/Rome';
      const savedAt = Number(savedAtRow?.value || Date.now());

      const calendar = new Map<string, GtfsCalendarEntry>();
      const svcRows = this.getStmt(
        entry,
        'svc_all',
        'SELECT service_id, mon, tue, wed, thu, fri, sat, sun, start_date, end_date FROM services',
      ).all() as Array<{
        service_id: string;
        mon: number;
        tue: number;
        wed: number;
        thu: number;
        fri: number;
        sat: number;
        sun: number;
        start_date: string;
        end_date: string;
      }>;
      for (const r of svcRows) {
        calendar.set(r.service_id, {
          days: [r.mon === 1, r.tue === 1, r.wed === 1, r.thu === 1, r.fri === 1, r.sat === 1, r.sun === 1],
          startDate: r.start_date,
          endDate: r.end_date,
        });
      }

      const calendarDates = new Map<string, GtfsCalendarDateEntry[]>();
      const excRows = this.getStmt(
        entry,
        'se_all',
        'SELECT service_id, date, exception_type FROM service_exceptions',
      ).all() as Array<{ service_id: string; date: string; exception_type: number }>;
      for (const e of excRows) {
        let list = calendarDates.get(e.service_id);
        if (!list) {
          list = [];
          calendarDates.set(e.service_id, list);
        }
        list.push({ date: e.date, exceptionType: e.exception_type });
      }

      const metroStopIds = new Set<string>();
      const metroRows = this.getStmt(
        entry,
        'stops_metro_ids',
        'SELECT stop_id FROM stops WHERE is_metro = 1',
      ).all() as Array<{ stop_id: string }>;
      for (const m of metroRows) metroStopIds.add(m.stop_id);

      const stopCountRow = this.getStmt(entry, 'stops_count', 'SELECT COUNT(*) AS c FROM stops').get() as
        | { c: number }
        | undefined;
      const stopCount = stopCountRow?.c ?? 0;

      const tripCountRow = this.getStmt(entry, 'trips_count', 'SELECT COUNT(*) AS c FROM trips').get() as
        | { c: number }
        | undefined;
      const tripCount = tripCountRow?.c ?? 0;

      const routeCountRow = this.getStmt(entry, 'routes_count', 'SELECT COUNT(*) AS c FROM routes').get() as
        | { c: number }
        | undefined;
      const routeCount = routeCountRow?.c ?? 0;

      const stopCache = new Map<string, GtfsStopMeta | null>();
      const tripCache = new Map<string, GtfsTripMeta | null>();
      const routeCache = new Map<string, GtfsRouteMeta | null>();
      const shapeCache = new Map<string, Float32Array | null>();
      const MAX_LAZY_CACHE = 10_000;
      const setCapped = <T>(map: Map<string, T>, k: string, v: T): void => {
        if (map.has(k)) map.delete(k);
        else if (map.size >= MAX_LAZY_CACHE) {
          const oldest = map.keys().next().value;
          if (oldest !== undefined) map.delete(oldest);
        }
        map.set(k, v);
      };

      // Preload small routes table once to eliminate N+1 route_by_id queries
      const preloadRouteRows = entry.db
        .prepare('SELECT route_id, short_name, long_name, route_type FROM routes')
        .all() as Array<{
        route_id: string;
        short_name: string;
        long_name: string;
        route_type: number | null;
      }>;
      for (const r of preloadRouteRows) {
        routeCache.set(r.route_id, {
          shortName: r.short_name,
          longName: r.long_name,
          routeType: r.route_type ?? undefined,
        });
      }

      const getStopMeta = (id: string): GtfsStopMeta | undefined => {
        if (stopCache.has(id)) return stopCache.get(id) ?? undefined;
        const row = this.getStop(feedId, id);
        setCapped(stopCache, id, row?.meta ?? null);
        return row?.meta;
      };

      const getNearbyStopPairs = (): Array<[string, GtfsStopMeta]> => {
        const center =
          nearCenter ??
          (() => {
            for (const v of stopCache.values()) {
              if (v) return { lat: v.lat, lon: v.lon };
            }
            return undefined;
          })();
        const nearby = center
          ? (this.queryStopsInBBox(
              feedId,
              center.lat - 0.01,
              center.lat + 0.01,
              center.lon - 0.012,
              center.lon + 0.012,
            ) ?? [])
          : [];
        return nearby.map((r) => [r.stopId, r.meta]);
      };

      const stopsProxy = new Proxy(new Map<string, GtfsStopMeta>(), {
        get: (_target, prop) => {
          if (prop === 'get') return (id: string) => getStopMeta(id);
          if (prop === 'has') return (id: string) => Boolean(getStopMeta(id));
          if (prop === Symbol.iterator || prop === 'entries') {
            return () => getNearbyStopPairs()[Symbol.iterator]();
          }
          if (prop === 'keys') {
            return () => getNearbyStopPairs().map((p) => p[0])[Symbol.iterator]();
          }
          if (prop === 'values') {
            return () => getNearbyStopPairs().map((p) => p[1])[Symbol.iterator]();
          }
          if (prop === 'size') return stopCount;
          return undefined;
        },
      });

      const getLiveEntry = (): OpenDbEntry | null => this.getEntry(feedId, url);

      const getAllTripPairs = (): Array<[string, GtfsTripMeta]> => {
        const cur = getLiveEntry();
        if (!cur) return [];
        try {
          const rows = this.getStmt(
            cur,
            'trips_all',
            'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips',
          ).all() as Array<{
            trip_id: string;
            route_id: string;
            service_id: string | null;
            headsign: string;
            direction_id: number;
            shape_id: string;
          }>;
          return rows.map((r) => [
            r.trip_id,
            {
              routeId: r.route_id,
              serviceId: r.service_id ?? undefined,
              headsign: r.headsign,
              directionId: r.direction_id,
              shapeId: r.shape_id,
            },
          ]);
        } catch {
          return [];
        }
      };

      const tripsProxy = new Proxy(new Map<string, GtfsTripMeta>(), {
        get: (_target, prop) => {
          if (prop === 'get') {
            return (id: string): GtfsTripMeta | undefined => {
              if (tripCache.has(id)) return tripCache.get(id) ?? undefined;
              const cur = getLiveEntry();
              if (!cur) return undefined;
              try {
                const r = this.getStmt(
                  cur,
                  'trip_by_id',
                  'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE trip_id = ?',
                ).get(id) as
                  | {
                      route_id: string;
                      service_id: string | null;
                      headsign: string;
                      direction_id: number;
                      shape_id: string;
                    }
                  | undefined;
                const val: GtfsTripMeta | null = r
                  ? {
                      routeId: r.route_id,
                      serviceId: r.service_id ?? undefined,
                      headsign: r.headsign,
                      directionId: r.direction_id,
                      shapeId: r.shape_id,
                    }
                  : null;
                setCapped(tripCache, id, val);
                return val ?? undefined;
              } catch {
                return undefined;
              }
            };
          }
          if (prop === 'has') {
            return (id: string): boolean => Boolean(tripsProxy.get(id));
          }
          if (prop === Symbol.iterator || prop === 'entries') {
            return () => getAllTripPairs()[Symbol.iterator]();
          }
          if (prop === 'keys') {
            return () => getAllTripPairs().map((p) => p[0])[Symbol.iterator]();
          }
          if (prop === 'values') {
            return () => getAllTripPairs().map((p) => p[1])[Symbol.iterator]();
          }
          if (prop === 'size') return tripCount;
          return undefined;
        },
      });

      const getAllRoutePairs = (): Array<[string, GtfsRouteMeta]> => {
        const cur = getLiveEntry();
        if (!cur) return [];
        try {
          const rows = this.getStmt(
            cur,
            'routes_all',
            'SELECT route_id, short_name, long_name, route_type FROM routes',
          ).all() as Array<{
            route_id: string;
            short_name: string;
            long_name: string;
            route_type: number | null;
          }>;
          return rows.map((r) => [
            r.route_id,
            {
              shortName: r.short_name,
              longName: r.long_name,
              routeType: r.route_type ?? undefined,
            },
          ]);
        } catch {
          return [];
        }
      };

      const routesProxy = new Proxy(new Map<string, GtfsRouteMeta>(), {
        get: (_target, prop) => {
          if (prop === 'get') {
            return (id: string): GtfsRouteMeta | undefined => {
              if (routeCache.has(id)) return routeCache.get(id) ?? undefined;
              const cur = getLiveEntry();
              if (!cur) return undefined;
              try {
                const r = this.getStmt(
                  cur,
                  'route_by_id',
                  'SELECT short_name, long_name, route_type FROM routes WHERE route_id = ?',
                ).get(id) as
                  | { short_name: string; long_name: string; route_type: number | null }
                  | undefined;
                const val: GtfsRouteMeta | null = r
                  ? {
                      shortName: r.short_name,
                      longName: r.long_name,
                      routeType: r.route_type ?? undefined,
                    }
                  : null;
                setCapped(routeCache, id, val);
                return val ?? undefined;
              } catch {
                return undefined;
              }
            };
          }
          if (prop === 'has') {
            return (id: string): boolean => Boolean(routesProxy.get(id));
          }
          if (prop === Symbol.iterator || prop === 'entries') {
            return () => getAllRoutePairs()[Symbol.iterator]();
          }
          if (prop === 'keys') {
            return () => getAllRoutePairs().map((p) => p[0])[Symbol.iterator]();
          }
          if (prop === 'values') {
            return () => getAllRoutePairs().map((p) => p[1])[Symbol.iterator]();
          }
          if (prop === 'size') return routeCount;
          return undefined;
        },
      });

      const shapesProxy = new Proxy(new Map<string, Float32Array>(), {
        get: (_target, prop) => {
          if (prop === 'get') {
            return (id: string): Float32Array | undefined => {
              if (shapeCache.has(id)) return shapeCache.get(id) ?? undefined;
              const cur = getLiveEntry();
              if (!cur) return undefined;
              try {
                const sRow = this.getStmt(
                  cur,
                  'shape_by_id',
                  'SELECT coords FROM shapes WHERE shape_id = ?',
                ).get(id) as { coords: Buffer | Uint8Array } | undefined;
                if (!sRow?.coords) {
                  setCapped(shapeCache, id, null);
                  return undefined;
                }
                const arr = toAlignedFloat32Array(sRow.coords);
                setCapped(shapeCache, id, arr);
                return arr;
              } catch {
                return undefined;
              }
            };
          }
          return undefined;
        },
      });

      return {
        stops: stopsProxy,
        trips: tripsProxy,
        routes: routesProxy,
        shapes: shapesProxy,
        routeFallbackTrips: new Map(),
        agencyTimezone,
        calendar,
        calendarDates,
        hasMetroRoutes: hasMetroRow?.value === '1' || metroStopIds.size > 0,
        metroStopIds,
        createdAt: savedAt,
      };
    } catch {
      return null;
    }
  }
}
