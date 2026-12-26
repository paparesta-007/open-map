import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type {
  BoundingBox,
  FuelPriceEntry,
  FuelStationRecord,
  FuelStationsResponse,
} from '../types.js';
import { haversineDistanceMeters } from '../utils/geo.js';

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

let cachedFuelSqliteCtor: SqliteCtor | null = null;
function openFuelSqlite(filePath: string, readonly = false): SqliteDb {
  if (!cachedFuelSqliteCtor) {
    if (IS_BUN) {
      cachedFuelSqliteCtor = (require('bun:sqlite') as { Database: SqliteCtor }).Database;
    } else {
      cachedFuelSqliteCtor = require('better-sqlite3') as SqliteCtor;
    }
  }
  if (IS_BUN) {
    return new cachedFuelSqliteCtor(filePath, readonly ? { readonly: true } : { create: true });
  }
  return new cachedFuelSqliteCtor(
    filePath,
    readonly ? { readonly: true, fileMustExist: true } : undefined,
  );
}

export interface FuelPriceServiceOptions {
  dbPath?: string;
  useSqlite?: boolean;
}

const MIMIT_STATIONS_URL =
  'https://www.mimit.gov.it/images/exportCSV/anagrafica_impianti_attivi.csv';
const MIMIT_PRICES_URL = 'https://www.mimit.gov.it/images/exportCSV/prezzo_alle_8.csv';
const MIMIT_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  Accept: 'text/csv,text/plain,*/*',
};

const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000; // 6 hours
const FUEL_PRIORITY: Record<string, number> = {
  Benzina: 0,
  Gasolio: 1,
  GPL: 2,
  Metano: 3,
};

function cleanCell(raw?: string): string {
  if (!raw) return '';
  return raw.replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
}

function detectDelimiter(headerLine: string): string {
  const pipes = (headerLine.match(/\|/g) ?? []).length;
  const semis = (headerLine.match(/;/g) ?? []).length;
  if (pipes >= semis && pipes >= 2) return '|';
  if (semis >= 2) return ';';
  return '|';
}

function parseExtractionDate(firstLine?: string): string | undefined {
  if (!firstLine) return undefined;
  const m = firstLine.match(/(\d{4}-\d{2}-\d{2}|\d{2}\/\d{2}\/\d{4})/);
  return m ? m[1] : firstLine.trim() || undefined;
}

export function normalizeFuelCategory(desc: string): string {
  const lower = desc.trim().toLowerCase();
  if (lower === 'benzina' || lower.startsWith('benzina ')) return 'Benzina';
  if (
    lower === 'gasolio' ||
    lower === 'diesel' ||
    lower.includes('blue diesel') ||
    lower.includes('hi-q diesel') ||
    lower.includes('excellium diesel') ||
    lower.includes('diesel supreme') ||
    lower.includes('hvo')
  ) {
    return lower === 'gasolio' ? 'Gasolio' : cleanCell(desc);
  }
  if (lower === 'gpl') return 'GPL';
  if (lower === 'metano' || lower.includes('gnl') || lower.includes('lng') || lower.includes('cng')) {
    return lower === 'metano' ? 'Metano' : cleanCell(desc);
  }
  return cleanCell(desc);
}

export interface ParsedStationsResult {
  extractedAt?: string;
  stationsById: Map<string, FuelStationRecord>;
}

export function parseMimitStationsCsv(rawCsv: string): ParsedStationsResult {
  const cleaned = rawCsv.charCodeAt(0) === 0xfeff ? rawCsv.slice(1) : rawCsv;
  const lines = cleaned.split(/\r?\n/);
  const stationsById = new Map<string, FuelStationRecord>();
  let headerIdx = -1;
  let delimiter = '|';
  let extractedAt: string | undefined;

  for (let i = 0; i < Math.min(5, lines.length); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.includes('idImpianto')) {
      headerIdx = i;
      delimiter = detectDelimiter(trimmed);
      break;
    }
    if (!extractedAt) extractedAt = parseExtractionDate(trimmed);
  }

  if (headerIdx < 0) return { extractedAt, stationsById };

  const headers = lines[headerIdx].split(delimiter).map((h) => h.trim());
  const col = (name: string) => headers.indexOf(name);
  const idIdx = col('idImpianto');
  const opIdx = col('Gestore');
  const brandIdx = col('Bandiera');
  const typeIdx = col('Tipo Impianto');
  const nameIdx = col('Nome Impianto');
  const addrIdx = col('Indirizzo');
  const cityIdx = col('Comune');
  const provIdx = col('Provincia');
  const latIdx = col('Latitudine');
  const lonIdx = col('Longitudine');

  if (idIdx < 0 || latIdx < 0 || lonIdx < 0) return { extractedAt, stationsById };

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < 6) continue;
    const cols = line.split(delimiter);
    const id = cleanCell(cols[idIdx]);
    if (!id) continue;

    const rawLat = cleanCell(cols[latIdx]).replace(',', '.');
    const rawLon = cleanCell(cols[lonIdx]).replace(',', '.');
    const lat = Number(rawLat);
    const lon = Number(rawLon);
    if (
      !Number.isFinite(lat) ||
      !Number.isFinite(lon) ||
      lat < 34 ||
      lat > 48.5 ||
      lon < 5 ||
      lon > 20
    ) {
      continue;
    }

    const brand = cleanCell(cols[brandIdx]) || 'Pompe Bianche';
    const name = cleanCell(cols[nameIdx]) || brand;

    stationsById.set(id, {
      id,
      operator: cleanCell(cols[opIdx]),
      brand,
      stationType: cleanCell(cols[typeIdx]) || 'Stradale',
      name,
      address: cleanCell(cols[addrIdx]),
      city: cleanCell(cols[cityIdx]),
      province: cleanCell(cols[provIdx]),
      lat,
      lon,
      prices: [],
    });
  }

  return { extractedAt, stationsById };
}

export function parseMimitPricesCsv(
  rawCsv: string,
  stationsById: Map<string, FuelStationRecord>,
): string | undefined {
  const lines = rawCsv.split(/\r?\n/);
  let headerIdx = -1;
  let delimiter = '|';
  let extractedAt: string | undefined;

  for (let i = 0; i < Math.min(5, lines.length); i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    if (trimmed.includes('idImpianto') && trimmed.includes('prezzo')) {
      headerIdx = i;
      delimiter = detectDelimiter(trimmed);
      break;
    }
    if (!extractedAt) extractedAt = parseExtractionDate(trimmed);
  }

  if (headerIdx < 0) return extractedAt;

  const headers = lines[headerIdx].split(delimiter).map((h) => h.trim());
  const idIdx = headers.indexOf('idImpianto');
  const fuelIdx = headers.indexOf('descCarburante');
  const priceIdx = headers.indexOf('prezzo');
  const selfIdx = headers.indexOf('isSelf');
  const dtIdx = headers.indexOf('dtComu');

  if (idIdx < 0 || fuelIdx < 0 || priceIdx < 0) return extractedAt;

  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < 6) continue;
    const cols = line.split(delimiter);
    const id = cleanCell(cols[idIdx]);
    const station = stationsById.get(id);
    if (!station) continue;

    const price = Number(cleanCell(cols[priceIdx]).replace(',', '.'));
    if (!Number.isFinite(price) || price <= 0.3 || price >= 6) continue;

    const fuel = cleanCell(cols[fuelIdx]);
    if (!fuel) continue;

    const entry: FuelPriceEntry = {
      fuel,
      price,
      isSelf: cleanCell(cols[selfIdx]) === '1',
      updatedAt: dtIdx >= 0 ? cleanCell(cols[dtIdx]) || undefined : undefined,
    };
    station.prices.push(entry);
  }

  for (const station of stationsById.values()) {
    if (station.prices.length > 1) {
      station.prices.sort((a, b) => {
        const pa = FUEL_PRIORITY[normalizeFuelCategory(a.fuel)] ?? 99;
        const pb = FUEL_PRIORITY[normalizeFuelCategory(b.fuel)] ?? 99;
        if (pa !== pb) return pa - pb;
        if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
        return a.price - b.price;
      });
    }
  }

  return extractedAt;
}

export class FuelPriceService {
  readonly useSqlite: boolean;
  readonly dbPath: string;
  private db: SqliteDb | null = null;
  private dbHasRtree = false;
  private dbHasFuelFlags = false;
  private dbHasFts = false;
  private dbTotalStations = 0;
  private dbStmts = new Map<string, SqliteStmt>();

  private stations: FuelStationRecord[] = [];
  private stationsById = new Map<string, FuelStationRecord>();
  private extractedAt?: string;
  private savedAt = 0;
  private refreshTimer?: NodeJS.Timeout;
  private inFlightRefresh?: Promise<void>;
  private stopped = false;

  constructor(options?: FuelPriceServiceOptions) {
    this.useSqlite =
      options?.useSqlite ??
      (process.env.FUEL_SQLITE_ENABLED !== 'false' && !process.env.VITEST);
    this.dbPath = path.resolve(
      options?.dbPath ??
        process.env.FUEL_SQLITE_PATH ??
        path.resolve(process.cwd(), '.cache/fuel/fuel.sqlite'),
    );
    if (this.useSqlite && fs.existsSync(this.dbPath)) {
      this.openReadOnlyDb();
    }
  }

  private getStmt(key: string, sql: string): SqliteStmt | null {
    if (!this.db) return null;
    let stmt = this.dbStmts.get(key);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this.dbStmts.set(key, stmt);
    }
    return stmt;
  }

  private closeDb(): void {
    this.dbStmts.clear();
    if (this.db) {
      try {
        this.db.close();
      } catch {
        // ignore close error
      }
      this.db = null;
    }
    this.dbHasRtree = false;
    this.dbHasFuelFlags = false;
    this.dbHasFts = false;
  }

  private openReadOnlyDb(): boolean {
    this.closeDb();
    if (!fs.existsSync(this.dbPath)) return false;
    try {
      const db = openFuelSqlite(this.dbPath, true);
      db.exec('PRAGMA cache_size = -1024; PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0; PRAGMA query_only = ON;');
      const rtree = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stations_rtree'")
        .get();
      const fts = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='stations_fts'")
        .get();
      const cols = db.prepare('PRAGMA table_info(stations)').all() as Array<{ name?: string }>;
      const hasFuelFlags = cols.some((c) => c.name === 'has_gasolio');
      const metaRows = db.prepare('SELECT key, value FROM meta').all() as Array<{
        key: string;
        value: string;
      }>;
      const meta = new Map(metaRows.map((r) => [r.key, r.value]));
      this.db = db;
      this.dbHasRtree = Boolean(rtree);
      this.dbHasFuelFlags = hasFuelFlags;
      this.dbHasFts = Boolean(fts);
      this.extractedAt = meta.get('extractedAt') || undefined;
      this.savedAt = Number(meta.get('savedAt') || 0);
      this.dbTotalStations = Number(meta.get('totalStations') || 0);
      return true;
    } catch {
      this.closeDb();
      return false;
    }
  }

  private writeStationsToSqlite(stations: FuelStationRecord[], extractedAt?: string): boolean {
    const dir = path.dirname(this.dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const tmpPath = `${this.dbPath}.tmp_${process.pid}_${Date.now()}`;
    const db = openFuelSqlite(tmpPath, false);
    try {
      db.exec('PRAGMA auto_vacuum = INCREMENTAL; PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY;');
      db.exec(`
        CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE stations (
          rowid INTEGER PRIMARY KEY,
          id TEXT UNIQUE NOT NULL,
          operator TEXT NOT NULL,
          brand TEXT NOT NULL,
          station_type TEXT NOT NULL,
          name TEXT NOT NULL,
          address TEXT NOT NULL,
          city TEXT NOT NULL,
          province TEXT NOT NULL,
          lat REAL NOT NULL,
          lon REAL NOT NULL,
          prices_json TEXT NOT NULL,
          search_text TEXT NOT NULL,
          has_benzina INTEGER NOT NULL DEFAULT 0,
          has_gasolio INTEGER NOT NULL DEFAULT 0,
          has_gpl INTEGER NOT NULL DEFAULT 0,
          has_metano INTEGER NOT NULL DEFAULT 0,
          has_self INTEGER NOT NULL DEFAULT 0
        );
      `);
      const insMeta = db.prepare('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)');
      const insStation = db.prepare(
        `INSERT INTO stations (id, operator, brand, station_type, name, address, city, province, lat, lon, prices_json, search_text, has_benzina, has_gasolio, has_gpl, has_metano, has_self)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const savedAt = Date.now();
      db.transaction(() => {
        insMeta.run('extractedAt', extractedAt ?? '');
        insMeta.run('savedAt', String(savedAt));
        insMeta.run('totalStations', String(stations.length));
        for (let i = 0; i < stations.length; i++) {
          const s = stations[i];
          const searchText = `${s.brand} ${s.name} ${s.address} ${s.city} ${s.province}`.toLowerCase();
          let hasBenzina = 0;
          let hasGasolio = 0;
          let hasGpl = 0;
          let hasMetano = 0;
          let hasSelf = 0;
          for (const p of s.prices) {
            const norm = normalizeFuelCategory(p.fuel).toLowerCase();
            if (norm.includes('benzina')) hasBenzina = 1;
            else if (norm.includes('gasolio') || norm.includes('diesel')) hasGasolio = 1;
            else if (norm.includes('gpl')) hasGpl = 1;
            else if (norm.includes('metano')) hasMetano = 1;
            if (p.isSelf) hasSelf = 1;
          }
          insStation.run(
            s.id,
            s.operator,
            s.brand,
            s.stationType,
            s.name,
            s.address,
            s.city,
            s.province,
            s.lat,
            s.lon,
            JSON.stringify(s.prices),
            searchText,
            hasBenzina,
            hasGasolio,
            hasGpl,
            hasMetano,
            hasSelf,
          );
        }
      })();
      try {
        db.exec(`
          CREATE VIRTUAL TABLE stations_rtree USING rtree(id, min_lat, max_lat, min_lon, max_lon);
          INSERT INTO stations_rtree (id, min_lat, max_lat, min_lon, max_lon)
          SELECT rowid, lat, lat, lon, lon FROM stations;
        `);
      } catch {
        // Fallback B-Tree index created below
      }
      try {
        db.exec(`
          CREATE VIRTUAL TABLE stations_fts USING fts5(
            id UNINDEXED,
            search_text,
            content='stations',
            content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 2'
          );
          INSERT INTO stations_fts(stations_fts) VALUES('rebuild');
        `);
      } catch {
        // Fallback LIKE search remains available
      }
      db.exec('CREATE INDEX idx_stations_lat_lon ON stations(lat, lon);');
      db.exec('PRAGMA optimize; PRAGMA journal_mode = WAL; PRAGMA wal_checkpoint(TRUNCATE);');
      db.close();

      this.closeDb();
      try { fs.rmSync(`${this.dbPath}-wal`, { force: true }); } catch {}
      try { fs.rmSync(`${this.dbPath}-shm`, { force: true }); } catch {}
      fs.renameSync(tmpPath, this.dbPath);

      const reopened = this.openReadOnlyDb();
      if (!reopened) return false;
      // Keep 0 station JS objects in V8 heap when backed by SQLite
      this.stations = [];
      this.stationsById.clear();
      return true;
    } catch {
      try { db.close(); } catch {}
      try { fs.rmSync(tmpPath, { force: true }); } catch {}
      if (!this.db && fs.existsSync(this.dbPath)) {
        this.openReadOnlyDb();
      }
      return false;
    }
  }

  private rowToStation(r: {
    id: string;
    operator: string;
    brand: string;
    station_type: string;
    name: string;
    address: string;
    city: string;
    province: string;
    lat: number;
    lon: number;
    prices_json: string;
  }): FuelStationRecord {
    let prices: FuelPriceEntry[] = [];
    try {
      prices = JSON.parse(r.prices_json) as FuelPriceEntry[];
    } catch {
      prices = [];
    }
    return {
      id: r.id,
      operator: r.operator,
      brand: r.brand,
      stationType: r.station_type,
      name: r.name,
      address: r.address,
      city: r.city,
      province: r.province,
      lat: r.lat,
      lon: r.lon,
      prices,
    };
  }

  getTotalStationsCount(): number {
    return this.useSqlite && this.db ? this.dbTotalStations : this.stations.length;
  }

  getInMemoryStationCount(): number {
    return this.stations.length + this.stationsById.size;
  }

  start(): void {
    this.stopped = false;
    const isFreshSqlite =
      this.useSqlite &&
      this.db !== null &&
      this.dbTotalStations > 0 &&
      Date.now() - this.savedAt < REFRESH_INTERVAL_MS;
    if (!isFreshSqlite) {
      void this.refresh();
    }
    this.refreshTimer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS);
    this.refreshTimer.unref();
  }

  stop(): void {
    this.stopped = true;
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = undefined;
    }
    this.closeDb();
  }

  seedStations(stations: FuelStationRecord[], extractedAt?: string): void {
    if (this.useSqlite && this.writeStationsToSqlite(stations, extractedAt)) {
      return;
    }
    this.stations = stations;
    this.stationsById = new Map(stations.map((s) => [s.id, s]));
    this.extractedAt = extractedAt;
  }

  async ensureLoaded(waitMs = 9000): Promise<void> {
    if (this.stopped || process.env.VITEST || this.getTotalStationsCount() > 0) return;
    const p = this.refresh();
    if (!p) return;
    await Promise.race([
      p,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, waitMs);
        t.unref();
      }),
    ]);
  }

  async refresh(): Promise<void> {
    if (this.stopped) return;
    if (this.inFlightRefresh) return this.inFlightRefresh;

    this.inFlightRefresh = (async () => {
      try {
        const [stRes, prRes] = await Promise.all([
          fetch(MIMIT_STATIONS_URL, {
            headers: MIMIT_HEADERS,
            signal: AbortSignal.timeout(25_000),
          }),
          fetch(MIMIT_PRICES_URL, {
            headers: MIMIT_HEADERS,
            signal: AbortSignal.timeout(25_000),
          }),
        ]);
        if (!stRes.ok || !prRes.ok) {
          console.warn(
            `[FuelPriceService] MIMIT HTTP ${stRes.status}/${prRes.status}`,
          );
          return;
        }
        const [stText, prText] = await Promise.all([stRes.text(), prRes.text()]);
        const parsed = parseMimitStationsCsv(stText);
        const priceDate = parseMimitPricesCsv(prText, parsed.stationsById);

        const activeStations: FuelStationRecord[] = [];
        for (const s of parsed.stationsById.values()) {
          if (s.prices.length > 0) activeStations.push(s);
        }
        if (activeStations.length > 0 && !this.stopped) {
          this.seedStations(activeStations, priceDate || parsed.extractedAt);
          console.log(
            `[FuelPriceService] Caricati ${activeStations.length} distributori MIMIT (estrazione ${this.extractedAt ?? 'n/d'})`,
          );
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(`[FuelPriceService] Impossibile scaricare CSV MIMIT: ${msg}`);
      } finally {
        this.inFlightRefresh = undefined;
        if (!this.stopped && this.getTotalStationsCount() === 0) {
          const retryTimer = setTimeout(() => {
            if (!this.stopped && this.getTotalStationsCount() === 0) {
              void this.refresh();
            }
          }, 60_000);
          retryTimer.unref();
        }
      }
    })();

    return this.inFlightRefresh;
  }

  getStationById(id: string): FuelStationRecord | undefined {
    if (this.useSqlite && this.db) {
      const stmt = this.getStmt(
        'by_id',
        'SELECT id, operator, brand, station_type, name, address, city, province, lat, lon, prices_json FROM stations WHERE id = ?',
      );
      const r = stmt?.get(id) as
        | {
            id: string;
            operator: string;
            brand: string;
            station_type: string;
            name: string;
            address: string;
            city: string;
            province: string;
            lat: number;
            lon: number;
            prices_json: string;
          }
        | undefined;
      return r ? this.rowToStation(r) : undefined;
    }
    return this.stationsById.get(id);
  }

  findNearestStation(
    lat: number,
    lon: number,
    maxDistMeters = 140,
  ): FuelStationRecord | undefined {
    let best: FuelStationRecord | undefined;
    let bestDist = maxDistMeters;
    const degTol = (maxDistMeters / 111_000) * 1.4;
    if (this.useSqlite && this.db) {
      const minLat = lat - degTol;
      const maxLat = lat + degTol;
      const minLon = lon - degTol * 1.5;
      const maxLon = lon + degTol * 1.5;
      const rows = this.querySqliteBBox(minLat, maxLat, minLon, maxLon);
      for (const s of rows) {
        const d = haversineDistanceMeters(lat, lon, s.lat, s.lon);
        if (d <= bestDist) {
          bestDist = d;
          best = s;
        }
      }
      return best;
    }
    for (const s of this.stations) {
      if (Math.abs(s.lat - lat) > degTol || Math.abs(s.lon - lon) > degTol * 1.5) continue;
      const d = haversineDistanceMeters(lat, lon, s.lat, s.lon);
      if (d <= bestDist) {
        bestDist = d;
        best = s;
      }
    }
    return best;
  }

  private querySqliteBBox(
    minLat: number,
    maxLat: number,
    minLon: number,
    maxLon: number,
    options?: {
      centerLat?: number;
      centerLon?: number;
      maxStations?: number;
      fuelFilter?: string;
      selfOnly?: boolean;
    },
  ): FuelStationRecord[] {
    if (!this.db) return [];
    const cLat = options?.centerLat ?? (minLat + maxLat) / 2;
    const cLon = options?.centerLon ?? (minLon + maxLon) / 2;
    const limit = options?.maxStations ?? 500;
    const fuel = options?.fuelFilter ?? '';
    const fuelCol =
      this.dbHasFuelFlags && fuel
        ? fuel === 'benzina'
          ? 's.has_benzina = 1'
          : fuel === 'gasolio' || fuel === 'diesel'
            ? 's.has_gasolio = 1'
            : fuel === 'gpl'
              ? 's.has_gpl = 1'
              : fuel === 'metano'
                ? 's.has_metano = 1'
                : ''
        : '';
    const selfClause = this.dbHasFuelFlags && options?.selfOnly ? 's.has_self = 1' : '';
    const extraFilters = [fuelCol, selfClause].filter(Boolean).join(' AND ');
    const whereExtra = extraFilters ? ` AND ${extraFilters}` : '';

    // Push filter + spatial sort + LIMIT into SQL so JSON.parse only runs on <= maxStations final rows
    const canPushLimit = this.dbHasFuelFlags && (!fuel || Boolean(fuelCol));
    const sql = this.dbHasRtree
      ? `SELECT s.id, s.operator, s.brand, s.station_type, s.name, s.address, s.city, s.province, s.lat, s.lon, s.prices_json
         FROM stations_rtree r
         JOIN stations s ON s.rowid = r.id
         WHERE r.max_lat >= ? AND r.min_lat <= ? AND r.max_lon >= ? AND r.min_lon <= ?${whereExtra}
         ORDER BY ((s.lat - ?) * (s.lat - ?) + (s.lon - ?) * (s.lon - ?))${canPushLimit ? ' LIMIT ?' : ''}`
      : `SELECT s.id, s.operator, s.brand, s.station_type, s.name, s.address, s.city, s.province, s.lat, s.lon, s.prices_json
         FROM stations s
         WHERE s.lat BETWEEN ? AND ? AND s.lon BETWEEN ? AND ?${whereExtra}
         ORDER BY ((s.lat - ?) * (s.lat - ?) + (s.lon - ?) * (s.lon - ?))${canPushLimit ? ' LIMIT ?' : ''}`;

    const stmtKey = `bbox:${this.dbHasRtree ? 'rt' : 'bt'}:${fuelCol}:${selfClause}:${canPushLimit ? 'lim' : 'all'}`;
    const stmt = this.getStmt(stmtKey, sql);
    const params = canPushLimit
      ? [minLat, maxLat, minLon, maxLon, cLat, cLat, cLon, cLon, limit]
      : [minLat, maxLat, minLon, maxLon, cLat, cLat, cLon, cLon];
    const rows = (stmt?.all(...params) ?? []) as Array<{
      id: string;
      operator: string;
      brand: string;
      station_type: string;
      name: string;
      address: string;
      city: string;
      province: string;
      lat: number;
      lon: number;
      prices_json: string;
    }>;
    return rows.map((r) => this.rowToStation(r));
  }

  getStationsInBounds(
    bbox: BoundingBox,
    options?: {
      maxStations?: number;
      fuelType?: string;
      selfOnly?: boolean;
    },
  ): FuelStationsResponse {
    const totalStations = this.getTotalStationsCount();
    const latSpan = Math.abs(bbox.maxLat - bbox.minLat);
    const lonSpan = Math.abs(bbox.maxLon - bbox.minLon);
    if (latSpan > 2.8 || lonSpan > 3.6) {
      return {
        extractedAt: this.extractedAt,
        totalStations,
        stations: [],
      };
    }

    const maxStations = Math.min(500, Math.max(20, options?.maxStations ?? 240));
    const fuelFilter = options?.fuelType?.trim().toLowerCase() || '';
    const selfOnly = Boolean(options?.selfOnly);

    const centerLat = (bbox.minLat + bbox.maxLat) / 2;
    const centerLon = (bbox.minLon + bbox.maxLon) / 2;

    const candidates =
      this.useSqlite && this.db
        ? this.querySqliteBBox(bbox.minLat, bbox.maxLat, bbox.minLon, bbox.maxLon, {
            centerLat,
            centerLon,
            maxStations,
            fuelFilter,
            selfOnly,
          })
        : this.stations;

    const matching: Array<{ station: FuelStationRecord; distSq: number; bestPrice: number }> = [];
    for (const s of candidates) {
      if (
        !(this.useSqlite && this.db) &&
        (s.lat < bbox.minLat ||
          s.lat > bbox.maxLat ||
          s.lon < bbox.minLon ||
          s.lon > bbox.maxLon)
      ) {
        continue;
      }
      let bestPrice = Infinity;
      for (const p of s.prices) {
        if (selfOnly && !p.isSelf) continue;
        if (fuelFilter) {
          const norm = normalizeFuelCategory(p.fuel).toLowerCase();
          if (!norm.includes(fuelFilter) && !p.fuel.toLowerCase().includes(fuelFilter)) continue;
        }
        if (p.price < bestPrice) bestPrice = p.price;
      }
      if ((fuelFilter || selfOnly) && !Number.isFinite(bestPrice)) continue;

      const dLat = s.lat - centerLat;
      const dLon = s.lon - centerLon;
      matching.push({ station: s, distSq: dLat * dLat + dLon * dLon, bestPrice });
    }

    matching.sort((a, b) => a.distSq - b.distSq);

    return {
      extractedAt: this.extractedAt,
      totalStations,
      stations: matching.slice(0, maxStations).map((m) => m.station),
    };
  }

  searchStations(query: string, lat?: number, lon?: number, limit = 8): FuelStationRecord[] {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    const tokens = q.split(/\s+/).filter(Boolean);
    const hits: Array<{ station: FuelStationRecord; score: number }> = [];

    let candidates: FuelStationRecord[];
    if (this.useSqlite && this.db) {
      const hasCoords = lat !== undefined && lon !== undefined && Number.isFinite(lat) && Number.isFinite(lon);
      const orderClause = hasCoords
        ? ' ORDER BY ((s.lat - ?) * (s.lat - ?) + (s.lon - ?) * (s.lon - ?))'
        : '';
      const coordParams = hasCoords ? [lat, lat, lon, lon] : [];
      type RawStationRow = {
        id: string;
        operator: string;
        brand: string;
        station_type: string;
        name: string;
        address: string;
        city: string;
        province: string;
        lat: number;
        lon: number;
        prices_json: string;
      };
      let rows: RawStationRow[] = [];
      if (this.dbHasFts) {
        try {
          const ftsQuery = tokens
            .map((t) => t.replace(/["'*^():-]/g, '').trim())
            .filter(Boolean)
            .map((t) => `"${t}"*`)
            .join(' AND ');
          if (ftsQuery) {
            rows = this.db
              .prepare(
                `SELECT s.id, s.operator, s.brand, s.station_type, s.name, s.address, s.city, s.province, s.lat, s.lon, s.prices_json
                 FROM stations_fts f
                 JOIN stations s ON s.rowid = f.rowid
                 WHERE stations_fts MATCH ?${orderClause} LIMIT 60`,
              )
              .all(ftsQuery, ...coordParams) as RawStationRow[];
          }
        } catch {
          rows = [];
        }
      }
      if (rows.length === 0) {
        const escLike = (s: string) => s.replace(/[\\%_]/g, (m) => `\\${m}`);
        const clauses = tokens.map(() => "s.search_text LIKE ? ESCAPE '\\'").join(' AND ');
        rows = this.db
          .prepare(
            `SELECT s.id, s.operator, s.brand, s.station_type, s.name, s.address, s.city, s.province, s.lat, s.lon, s.prices_json
             FROM stations s WHERE ${clauses}${orderClause} LIMIT 60`,
          )
          .all(...tokens.map((t) => `%${escLike(t)}%`), ...coordParams) as RawStationRow[];
      }
      candidates = rows.map((r) => this.rowToStation(r));
    } else {
      candidates = this.stations;
    }

    for (const s of candidates) {
      if (!(this.useSqlite && this.db)) {
        const hay = `${s.brand} ${s.name} ${s.address} ${s.city} ${s.province}`.toLowerCase();
        if (!tokens.every((t) => hay.includes(t))) continue;
      }

      let score = 0;
      if (s.city.toLowerCase().startsWith(q)) score += 40;
      if (s.brand.toLowerCase().includes(q)) score += 20;
      if (lat !== undefined && lon !== undefined) {
        const km = haversineDistanceMeters(lat, lon, s.lat, s.lon) / 1000;
        score -= Math.min(35, km * 0.25);
      }
      hits.push({ station: s, score });
    }

    hits.sort((a, b) => b.score - a.score);
    return hits.slice(0, limit).map((h) => h.station);
  }

  getExtractedAt(): string | undefined {
    return this.extractedAt;
  }
}
