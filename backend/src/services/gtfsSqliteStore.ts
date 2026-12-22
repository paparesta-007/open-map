import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type {
  CompactGtfsIndex,
  GtfsCalendarDateEntry,
  GtfsCalendarEntry,
  GtfsRouteMeta,
  GtfsStopMeta,
  GtfsTripMeta,
} from '../utils/gtfsParser.js';
import { parseCsvLine } from '../utils/gtfsParser.js';
import { streamZipEntryLines } from '../utils/zipSelectiveExtractor.js';

const require = createRequire(import.meta.url);
const IS_BUN = typeof (globalThis as { Bun?: unknown }).Bun !== 'undefined';

interface SqliteStmt {
  get(...params: unknown[]): unknown;
  all(...params: unknown[]): unknown[];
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

interface OpenDbEntry {
  db: SqliteDb;
  readonly: boolean;
  hasRtree: boolean;
  hasFts: boolean;
  stmts: Map<string, SqliteStmt>;
}

export interface SqliteStopRow {
  stopId: string;
  meta: GtfsStopMeta;
  isMetro: boolean;
  routeTypes?: number[];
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
  return `url_${crypto.createHash('sha256').update(url).digest('hex').slice(0, 16)}`;
}

export class GtfsSqliteStore {
  readonly enabled: boolean;
  readonly runtimeDriver: 'bun:sqlite' | 'better-sqlite3' = IS_BUN ? 'bun:sqlite' : 'better-sqlite3';
  private readonly cacheDir: string;
  private readonly maxOpenDbs: number;
  private readonly openDbs = new Map<string, OpenDbEntry>();
  private readonly feedToStorageKey = new Map<string, string>();
  private readonly inFlightStopTimes = new Map<string, Promise<boolean>>();

  constructor(options?: { cacheDir?: string; enabled?: boolean; maxOpenDbs?: number }) {
    this.enabled =
      options?.enabled ??
      (process.env.GTFS_SQLITE_ENABLED !== 'false' &&
        process.env.GTFS_DISK_CACHE !== 'false' &&
        !process.env.VITEST);
    const defaultDir = path.resolve(process.cwd(), '.cache/gtfs');
    this.cacheDir = path.resolve(options?.cacheDir ?? (process.env.GTFS_CACHE_DIR || defaultDir));
    this.maxOpenDbs = Math.max(2, options?.maxOpenDbs ?? 6);
  }

  private getStorageKey(feedId: string, url?: string): string {
    if (url) {
      const k = hashUrlKey(url);
      this.feedToStorageKey.set(feedId, k);
      return k;
    }
    return this.feedToStorageKey.get(feedId) ?? feedId.replace(/[^a-zA-Z0-9._-]+/g, '_');
  }

  private dbPath(storageKey: string): string {
    return path.join(this.cacheDir, storageKey, 'gtfs.sqlite');
  }

  hasDatabase(feedId: string, url?: string): boolean {
    if (!this.enabled) return false;
    const key = this.getStorageKey(feedId, url);
    if (fs.existsSync(this.dbPath(key))) return true;
    const fallbackKey = feedId.replace(/[^a-zA-Z0-9._-]+/g, '_');
    if (fallbackKey !== key && fs.existsSync(this.dbPath(fallbackKey))) {
      this.feedToStorageKey.set(feedId, fallbackKey);
      return true;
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
      let stopModesReady = false;
      try {
        const stRow = db
          .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
          .get() as { value?: string } | undefined;
        stopTimesReady = stRow?.value === '1';
        const modesRow = db
          .prepare("SELECT value FROM meta WHERE key = 'stopModesReady'")
          .get() as { value?: string } | undefined;
        stopModesReady = modesRow?.value === '1';
      } catch {
        // ignore meta inspection errors
      }
      return {
        hasRtree,
        hasFts: hasFtsTbl && hasNameIdx,
        hasStopModesTbl,
        stopTimesReady,
        stopModesReady,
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
          'PRAGMA cache_size = -2048; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0; PRAGMA query_only = ON;',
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
            'PRAGMA cache_size = -2048; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0; PRAGMA query_only = ON;',
          );
          flags = inspectFlags(roDb);
        }

        evictIfNeeded();
        const entry: OpenDbEntry = {
          db: roDb,
          readonly: true,
          hasRtree: flags.hasRtree,
          hasFts: flags.hasFts,
          stmts: new Map(),
        };
        this.openDbs.set(key, entry);
        return entry;
      }

      const db = openSqliteDatabase(filePath, false);
      db.exec(
        'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA cache_size = -2048; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0;',
      );
      const flags = inspectFlags(db);
      const hasFts = flags.hasFts ? true : this.ensureSearchIndexes(db);
      evictIfNeeded();
      const entry: OpenDbEntry = {
        db,
        readonly: false,
        hasRtree: flags.hasRtree,
        hasFts,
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

      db.transaction(() => {
        db.exec(`
          INSERT OR REPLACE INTO stop_modes (stop_id, route_types)
          SELECT st.stop_id, GROUP_CONCAT(DISTINCT r.route_type)
          FROM stop_times st
          JOIN trips t ON t.trip_id = st.trip_id
          JOIN routes r ON r.route_id = t.route_id
          WHERE r.route_type IS NOT NULL
          GROUP BY st.stop_id;
        `);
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
      `);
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
        CREATE TABLE stop_times (
          trip_id TEXT NOT NULL,
          stop_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          arrival_sec INTEGER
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
          oldDb.close();
          if (readyRow?.value === '1' && urlRow?.value === url) {
            db.exec(`ATTACH DATABASE '${finalPath.replace(/'/g, "''")}' AS old_db`);
            db.exec('INSERT INTO stop_times SELECT trip_id, stop_id, seq, arrival_sec FROM old_db.stop_times');
            db.exec('DETACH DATABASE old_db');
            db.exec(`
              CREATE INDEX idx_st_trip ON stop_times(trip_id, seq);
              CREATE INDEX idx_st_stop ON stop_times(stop_id);
            `);
            insertMeta.run('stopTimesReady', '1');
          }
        } catch {
          // Non-fatal
        }
      }

      db.exec('PRAGMA optimize; PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();

      await fsp.rm(`${finalPath}-wal`, { force: true }).catch(() => undefined);
      await fsp.rm(`${finalPath}-shm`, { force: true }).catch(() => undefined);
      await fsp.rename(tmpPath, finalPath);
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
   * Streams `stop_times.txt` directly into SQLite with batched transactions and builds indexes once.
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
          const row = this.getStmt(entry, 'meta_st_ready', "SELECT value FROM meta WHERE key = 'stopTimesReady'").get() as
            | { value?: string }
            | undefined;
          if (row?.value === '1') return true;
        } catch {
          return false;
        }
      }

      try {
        db.exec(`
          DROP TABLE IF EXISTS stop_times_staging;
          CREATE TABLE stop_times_staging (
            trip_id TEXT NOT NULL,
            stop_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            arrival_sec INTEGER
          );
        `);

        const insertStmt = db.prepare(
          'INSERT INTO stop_times_staging (trip_id, stop_id, seq, arrival_sec) VALUES (?, ?, ?, ?)',
        );
        let tripCol = -1;
        let stopCol = -1;
        let seqCol = -1;
        let arrCol = -1;
        let depCol = -1;
        let batch: Array<[string, string, number, number | null]> = [];
        let totalRows = 0;

        const flushBatch = db.transaction((rows: Array<[string, string, number, number | null]>) => {
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            insertStmt.run(r[0], r[1], r[2], r[3]);
          }
        });

        await streamZipEntryLines(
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
            const seq = Number(cols[seqCol] || 0);
            const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
            const sec = rawTime ? parseGtfsClockToSec(rawTime) : undefined;
            batch.push([tid, sid, Number.isFinite(seq) ? seq : 0, sec ?? null]);
            if (batch.length >= 10_000) {
              flushBatch(batch);
              totalRows += batch.length;
              batch = [];
            }
          },
          headers,
          45_000,
        );

        if (batch.length > 0) {
          flushBatch(batch);
          totalRows += batch.length;
          batch = [];
        }

        if (totalRows === 0) {
          db.exec('DROP TABLE IF EXISTS stop_times_staging;');
          return false;
        }

        db.exec(`
          CREATE INDEX idx_st_stage_trip ON stop_times_staging(trip_id, seq);
          CREATE INDEX idx_st_stage_stop ON stop_times_staging(stop_id);
        `);
        db.transaction(() => {
          db.exec(`
            DROP TABLE IF EXISTS stop_times;
            ALTER TABLE stop_times_staging RENAME TO stop_times;
          `);
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
          db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopModesReady', '0')").run();
        })();
        // Invalidate cached prepared statements referencing the old stop_times table
        entry.stmts.delete('st_by_trip');
        entry.stmts.delete('st_by_stop');
        this.ensureStopModes(db);
        try {
          db.exec('PRAGMA incremental_vacuum; PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);');
        } catch {
          // Non-fatal
        }
        this.closeDbByKey(key);
        return true;
      } catch {
        try {
          db.exec('DROP TABLE IF EXISTS stop_times_staging;');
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

  getMeta(feedId: string): { url?: string; savedAt: number; agencyTimezone: string; stopTimesReady: boolean } | null {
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
        stopTimesReady: map.get('stopTimesReady') === '1',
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
      const stmt = this.getStmt(
        entry,
        'stop_meta_by_id',
        'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station FROM stops WHERE stop_id = ?',
      );
      for (const sid of stopIds) {
        const r = stmt.get(sid) as
          | {
              stop_id: string;
              code: string | null;
              name: string;
              desc_text: string | null;
              lat: number;
              lon: number;
              location_type: number | null;
              parent_station: string | null;
            }
          | undefined;
        if (r) {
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
          const buf = sRow.coords;
          const floats = new Float32Array(
            buf.buffer,
            buf.byteOffset,
            Math.floor(buf.byteLength / 4),
          );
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
    if (!entry) return null;
    try {
      const readyRow = this.getStmt(
        entry,
        'meta_st_ready',
        "SELECT value FROM meta WHERE key = 'stopTimesReady'",
      ).get() as { value?: string } | undefined;
      if (readyRow?.value !== '1') return null;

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

  getStopsArrivals(
    feedId: string,
    stopIds: Set<string>,
  ): Map<string, Map<string, SqliteStopArrivalRow>> | null {
    const entry = this.getEntry(feedId);
    if (!entry || stopIds.size === 0) return null;
    try {
      const readyRow = this.getStmt(
        entry,
        'meta_st_ready',
        "SELECT value FROM meta WHERE key = 'stopTimesReady'",
      ).get() as { value?: string } | undefined;
      if (readyRow?.value !== '1') return null;

      const out = new Map<string, Map<string, SqliteStopArrivalRow>>();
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

  searchStops(feedId: string, token: string, rawLower: string, limit = 60): SqliteStopRow[] | null {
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
      };
      const rowMap = new Map<string, RawStop>();
      const ftsClean = token
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();

      if (entry.hasFts && ftsClean.length > 0) {
        try {
          const ftsExpr = ftsClean
            .split(/\s+/)
            .filter(Boolean)
            .map((part) => `"${part.replace(/"/g, '')}"*`)
            .join(' ');
          if (ftsExpr) {
            const ftsRows = this.getStmt(
              entry,
              'stops_search_fts',
              `SELECT s.stop_id, s.code, s.name, s.desc_text, s.lat, s.lon, s.location_type, s.parent_station, s.is_metro
               FROM stops_fts f
               JOIN stops s ON s.rowid = f.rowid
               WHERE stops_fts MATCH ?
               LIMIT ?`,
            ).all(ftsExpr, limit) as RawStop[];
            for (const r of ftsRows) rowMap.set(r.stop_id, r);
          }
        } catch {
          // Fall back to standard B-Tree / LIKE query
        }
      }

      if (rowMap.size < limit) {
        const remaining = limit - rowMap.size;
        const like = `%${token.toLowerCase()}%`;
        const extraRows =
          rowMap.size > 0
            ? (this.getStmt(
                entry,
                'stops_search_exact',
                'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE LOWER(code) = ? OR LOWER(stop_id) = ? LIMIT ?',
              ).all(rawLower, rawLower, remaining) as RawStop[])
            : (this.getStmt(
                entry,
                'stops_search',
                'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE LOWER(name) LIKE ? OR LOWER(code) = ? OR LOWER(stop_id) = ? LIMIT ?',
              ).all(like, rawLower, rawLower, limit) as RawStop[]);
        for (const r of extraRows) {
          if (!rowMap.has(r.stop_id)) rowMap.set(r.stop_id, r);
        }
      }

      if (rowMap.size === 0 && token.trim().length > 0) {
        const like = `%${token.toLowerCase()}%`;
        const likeRows = this.getStmt(
          entry,
          'stops_search',
          'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE LOWER(name) LIKE ? OR LOWER(code) = ? OR LOWER(stop_id) = ? LIMIT ?',
        ).all(like, rawLower, rawLower, limit) as RawStop[];
        for (const r of likeRows) {
          if (!rowMap.has(r.stop_id)) rowMap.set(r.stop_id, r);
        }
      }

      return Array.from(rowMap.values())
        .slice(0, limit)
        .map((r) => ({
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
        }));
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

      const tripCountRow = this.getStmt(entry, 'trips_count', 'SELECT COUNT(*) AS c FROM trips').get() as
        | { c: number }
        | undefined;
      const tripCount = tripCountRow?.c ?? 0;

      const stopCache = new Map<string, GtfsStopMeta | null>();
      const tripCache = new Map<string, GtfsTripMeta | null>();
      const routeCache = new Map<string, GtfsRouteMeta | null>();
      const shapeCache = new Map<string, Float32Array | null>();

      const getStopMeta = (id: string): GtfsStopMeta | undefined => {
        if (stopCache.has(id)) return stopCache.get(id) ?? undefined;
        const row = this.getStop(feedId, id);
        stopCache.set(id, row?.meta ?? null);
        return row?.meta;
      };

      const stopsProxy = new Proxy(new Map<string, GtfsStopMeta>(), {
        get: (_target, prop) => {
          if (prop === 'get') return (id: string) => getStopMeta(id);
          if (prop === 'has') return (id: string) => Boolean(getStopMeta(id));
          if (prop === Symbol.iterator) {
            return () => {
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
              const pairs: Array<[string, GtfsStopMeta]> = nearby.map((r) => [r.stopId, r.meta]);
              return pairs[Symbol.iterator]();
            };
          }
          if (prop === 'size') return stopCache.size;
          return undefined;
        },
      });

      const tripsProxy = new Proxy(new Map<string, GtfsTripMeta>(), {
        get: (_target, prop) => {
          if (prop === 'get') {
            return (id: string): GtfsTripMeta | undefined => {
              if (tripCache.has(id)) return tripCache.get(id) ?? undefined;
              const r = this.getStmt(
                entry,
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
              tripCache.set(id, val);
              return val ?? undefined;
            };
          }
          if (prop === 'size') return tripCount;
          return undefined;
        },
      });

      const routesProxy = new Proxy(new Map<string, GtfsRouteMeta>(), {
        get: (_target, prop) => {
          if (prop === 'get') {
            return (id: string): GtfsRouteMeta | undefined => {
              if (routeCache.has(id)) return routeCache.get(id) ?? undefined;
              const r = this.getStmt(
                entry,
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
              routeCache.set(id, val);
              return val ?? undefined;
            };
          }
          return undefined;
        },
      });

      const shapesProxy = new Proxy(new Map<string, Float32Array>(), {
        get: (_target, prop) => {
          if (prop === 'get') {
            return (id: string): Float32Array | undefined => {
              if (shapeCache.has(id)) return shapeCache.get(id) ?? undefined;
              const sRow = this.getStmt(
                entry,
                'shape_by_id',
                'SELECT coords FROM shapes WHERE shape_id = ?',
              ).get(id) as { coords: Buffer | Uint8Array } | undefined;
              if (!sRow?.coords) {
                shapeCache.set(id, null);
                return undefined;
              }
              const buf = sRow.coords;
              const arr = new Float32Array(
                buf.buffer,
                buf.byteOffset,
                Math.floor(buf.byteLength / 4),
              );
              shapeCache.set(id, arr);
              return arr;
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
        metroStopIds: metroStopIds.size > 0 ? metroStopIds : undefined,
        createdAt: savedAt,
      };
    } catch {
      return null;
    }
  }
}
