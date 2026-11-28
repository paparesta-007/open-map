import Database from 'better-sqlite3';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type {
  CompactGtfsIndex,
  GtfsRouteMeta,
  GtfsStopMeta,
  GtfsTripMeta,
} from '../utils/gtfsParser.js';
import { streamZipEntryLines } from '../utils/zipSelectiveExtractor.js';
import { parseCsvLine } from '../utils/gtfsParser.js';

export interface SqliteStopRow {
  stopId: string;
  meta: GtfsStopMeta;
  isMetro: boolean;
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
  private readonly cacheDir: string;
  private readonly maxOpenDbs: number;
  private readonly openDbs = new Map<string, Database.Database>();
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

  private getDb(feedId: string, url?: string): Database.Database | null {
    if (!this.enabled) return null;
    const key = this.getStorageKey(feedId, url);
    const existing = this.openDbs.get(key);
    if (existing) {
      // Touch LRU
      this.openDbs.delete(key);
      this.openDbs.set(key, existing);
      return existing;
    }

    const filePath = this.dbPath(key);
    if (!fs.existsSync(filePath)) return null;

    try {
      const db = new Database(filePath, { readonly: false, fileMustExist: true });
      db.pragma('journal_mode = WAL');
      db.pragma('synchronous = NORMAL');
      db.pragma('cache_size = -2048'); // 2 MB cap per open DB
      db.pragma('temp_store = MEMORY');
      db.pragma('mmap_size = 0');

      if (this.openDbs.size >= this.maxOpenDbs) {
        const oldestKey = this.openDbs.keys().next().value;
        if (oldestKey) {
          const oldDb = this.openDbs.get(oldestKey);
          this.openDbs.delete(oldestKey);
          try {
            oldDb?.close();
          } catch {
            // ignore close error
          }
        }
      }
      this.openDbs.set(key, db);
      return db;
    } catch {
      return null;
    }
  }

  private closeDbByKey(storageKey: string): void {
    const db = this.openDbs.get(storageKey);
    if (db) {
      this.openDbs.delete(storageKey);
      try {
        db.close();
      } catch {
        // ignore
      }
    }
  }

  closeAll(): void {
    for (const db of this.openDbs.values()) {
      try {
        db.close();
      } catch {
        // ignore
      }
    }
    this.openDbs.clear();
  }

  /**
   * Atomically writes a CompactGtfsIndex into `<storageKey>/gtfs.sqlite`,
   * preserving any existing `stop_times` rows if `preserveStopTimes` is true and URL matches.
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

    // Close existing handle before replacing file
    this.closeDbByKey(key);

    const db = new Database(tmpPath);
    try {
      db.pragma('journal_mode = OFF');
      db.pragma('synchronous = OFF');
      db.pragma('temp_store = MEMORY');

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

      // Create indexes after bulk load for speed
      db.exec(`
        CREATE INDEX idx_stops_lat_lon ON stops(lat, lon);
        CREATE INDEX idx_stops_name ON stops(name);
        CREATE INDEX idx_routes_short_upper ON routes(short_upper);
        CREATE INDEX idx_trips_route_dir ON trips(route_id, direction_id);
        CREATE INDEX idx_se_svc ON service_exceptions(service_id);
      `);

      // If previous DB had stop_times for same URL and we aren't forcing reset, copy them over
      if (!options?.forceResetStopTimes && fs.existsSync(finalPath)) {
        try {
          const oldDb = new Database(finalPath, { readonly: true });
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
          // Non-fatal: stop_times will be re-indexed on demand or in nightly batch
        }
      }

      db.pragma('journal_mode = WAL');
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
   * Streams `stop_times.txt` directly into the SQLite `stop_times` table with batched transactions
   * and builds indexes once at the end. Zero intermediate `.tsv` or `.tsv.gz` files needed.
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
      const db = this.getDb(feedId, url);
      if (!db) return false;

      if (!forceRefresh) {
        try {
          const row = db
            .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
            .get() as { value?: string } | undefined;
          if (row?.value === '1') return true;
        } catch {
          return false;
        }
      }

      try {
        db.exec('DROP INDEX IF EXISTS idx_st_trip; DROP INDEX IF EXISTS idx_st_stop; DELETE FROM stop_times;');
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '0')").run();

        const insertStmt = db.prepare(
          'INSERT INTO stop_times (trip_id, stop_id, seq, arrival_sec) VALUES (?, ?, ?, ?)',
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

        if (totalRows === 0) return false;

        db.exec(`
          CREATE INDEX idx_st_trip ON stop_times(trip_id, seq);
          CREATE INDEX idx_st_stop ON stop_times(stop_id);
        `);
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesReady', '1')").run();
        return true;
      } catch {
        return false;
      } finally {
        this.inFlightStopTimes.delete(inflightKey);
      }
    })();

    this.inFlightStopTimes.set(inflightKey, task);
    return task;
  }

  getMeta(feedId: string): { url?: string; savedAt: number; agencyTimezone: string; stopTimesReady: boolean } | null {
    const db = this.getDb(feedId);
    if (!db) return null;
    try {
      const rows = db.prepare('SELECT key, value FROM meta').all() as Array<{ key: string; value: string }>;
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
    const db = this.getDb(feedId);
    if (!db) return null;
    try {
      const rows = db
        .prepare(
          'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE lat BETWEEN ? AND ? AND lon BETWEEN ? AND ?',
        )
        .all(minLat, maxLat, minLon, maxLon) as Array<{
        stop_id: string;
        code: string | null;
        name: string;
        desc_text: string | null;
        lat: number;
        lon: number;
        location_type: number | null;
        parent_station: string | null;
        is_metro: number;
      }>;
      return rows.map((r) => ({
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

  getStop(feedId: string, stopId: string): SqliteStopRow | null {
    const db = this.getDb(feedId);
    if (!db) return null;
    try {
      const r = db
        .prepare(
          'SELECT stop_id, code, name, desc_text, lat, lon, location_type, parent_station, is_metro FROM stops WHERE stop_id = ?',
        )
        .get(stopId) as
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
    const db = this.getDb(feedId);
    if (!db) return null;
    const out = new Map<string, GtfsStopMeta>();
    if (stopIds.length === 0) return out;
    try {
      const stmt = db.prepare(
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
    const db = this.getDb(feedId);
    if (!db) return null;
    try {
      const tzRow = db
        .prepare("SELECT value FROM meta WHERE key = 'agencyTimezone'")
        .get() as { value?: string } | undefined;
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
        tripRow = db
          .prepare(
            'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE trip_id = ?',
          )
          .get(tripId) as TripRow | undefined;
        if (tripRow) matchedExactTrip = true;
      }

      const strippedRouteId =
        rawRouteId.endsWith('U') && rawRouteId.length > 1 ? rawRouteId.slice(0, -1) : rawRouteId;
      const strippedShort =
        shortUpper.endsWith('U') && shortUpper.length > 1 ? shortUpper.slice(0, -1) : shortUpper;

      if (!tripRow) {
        const findByRouteDir = db.prepare(
          'SELECT trip_id, route_id, service_id, headsign, direction_id, shape_id FROM trips WHERE route_id = ? AND direction_id = ? LIMIT 1',
        );
        const findByRoute = db.prepare(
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
          const findRouteByShort = db.prepare(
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
        const r = db
          .prepare('SELECT short_name, long_name, route_type FROM routes WHERE route_id = ?')
          .get(effectiveRouteId) as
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
        const sRow = db
          .prepare('SELECT coords FROM shapes WHERE shape_id = ?')
          .get(tripRow.shape_id) as { coords: Buffer } | undefined;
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
    const db = this.getDb(feedId);
    if (!db) return null;
    try {
      const readyRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
        .get() as { value?: string } | undefined;
      if (readyRow?.value !== '1') return null;

      const rows = db
        .prepare('SELECT stop_id, seq, arrival_sec FROM stop_times WHERE trip_id = ? ORDER BY seq ASC')
        .all(tripId) as Array<{ stop_id: string; seq: number; arrival_sec: number | null }>;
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
    const db = this.getDb(feedId);
    if (!db || stopIds.size === 0) return null;
    try {
      const readyRow = db
        .prepare("SELECT value FROM meta WHERE key = 'stopTimesReady'")
        .get() as { value?: string } | undefined;
      if (readyRow?.value !== '1') return null;

      const out = new Map<string, Map<string, SqliteStopArrivalRow>>();
      const stmt = db.prepare(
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
    const db = this.getDb(feedId);
    if (!db) return null;
    try {
      const dayCols = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
      const dayCol = dayCols[weekdayIdx] || 'mon';
      const active = new Set<string>();

      const svcRows = db
        .prepare(
          `SELECT service_id FROM services WHERE ${dayCol} = 1 AND start_date <= ? AND end_date >= ?`,
        )
        .all(yyyymmdd, yyyymmdd) as Array<{ service_id: string }>;
      for (const r of svcRows) active.add(r.service_id);

      const excRows = db
        .prepare('SELECT service_id, exception_type FROM service_exceptions WHERE date = ?')
        .all(yyyymmdd) as Array<{ service_id: string; exception_type: number }>;
      for (const e of excRows) {
        if (e.exception_type === 1) active.add(e.service_id);
        else if (e.exception_type === 2) active.delete(e.service_id);
      }
      return active;
    } catch {
      return null;
    }
  }
}
