import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCsvLine } from '../utils/gtfsParser.js';
import { streamZipEntryLines } from '../utils/zipSelectiveExtractor.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_GTFS_CACHE_DIR = path.resolve(MODULE_DIR, '../../.cache/gtfs');

export interface DiskStopTimeEntry {
  stopId: string;
  sequence: number;
  arrivalSec?: number;
}

export interface DiskStopArrivalEntry {
  sec: number;
  seq?: number;
}

export interface FeedDiskMeta {
  feedId: string;
  url: string;
  etag?: string;
  lastModified?: string;
  contentLength?: string;
  indexedAt: number;
  staticReady: boolean;
  stopTimesReady: boolean;
  bucketCount: number;
  rowCount?: number;
}

export interface GtfsDiskCacheOptions {
  cacheDir?: string;
  enabled?: boolean;
  ttlMs?: number;
}

const DEFAULT_TTL_MS = 6 * 60 * 60 * 1000;
const BUCKET_COUNT = 64;
const FLUSH_BATCH_ROWS = 16_000;

function fnv1aBucket(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return String((hash >>> 0) % BUCKET_COUNT).padStart(2, '0');
}

function parseClockSeconds(rawTime: string): number | undefined {
  const m = rawTime.trim().match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!m) return undefined;
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

function sanitizeTsvField(val: string): string {
  return val.replace(/[\t\r\n]/g, ' ').trim();
}

export function storageKeyForGtfsUrl(url: string): string {
  const hash = crypto.createHash('sha256').update(url.trim()).digest('hex').slice(0, 16);
  return `url_${hash}`;
}

export class GtfsDiskCache {
  readonly cacheDir: string;
  readonly enabled: boolean;
  readonly ttlMs: number;

  private readonly metaCache = new Map<string, FeedDiskMeta>();
  private readonly inFlightIndex = new Map<string, Promise<boolean>>();
  private readonly feedStorageKeys = new Map<string, string>();
  private feedMapLoaded = false;
  private feedMapWriteChain: Promise<void> = Promise.resolve();

  constructor(options?: GtfsDiskCacheOptions) {
    this.cacheDir =
      options?.cacheDir ||
      process.env.GTFS_CACHE_DIR ||
      DEFAULT_GTFS_CACHE_DIR;
    this.enabled =
      options?.enabled ?? (!process.env.VITEST && process.env.GTFS_DISK_CACHE !== 'false');
    this.ttlMs = options?.ttlMs ?? DEFAULT_TTL_MS;
  }

  private feedMapPath(): string {
    return path.join(this.cacheDir, '_feed-url-map.json');
  }

  private async ensureFeedMapLoaded(): Promise<void> {
    if (this.feedMapLoaded) return;
    this.feedMapLoaded = true;
    try {
      const raw = await fsp.readFile(this.feedMapPath(), 'utf8');
      const parsed = JSON.parse(raw) as Record<string, string>;
      if (parsed && typeof parsed === 'object') {
        for (const [feedId, key] of Object.entries(parsed)) {
          if (typeof key === 'string' && key && !this.feedStorageKeys.has(feedId)) {
            this.feedStorageKeys.set(feedId, key);
          }
        }
      }
    } catch {
      // No map persisted yet
    }
  }

  private async rememberFeedUrlKey(feedId: string, url: string): Promise<string> {
    await this.ensureFeedMapLoaded();
    const key = storageKeyForGtfsUrl(url);
    if (this.feedStorageKeys.get(feedId) === key) return key;
    this.feedStorageKeys.set(feedId, key);
    this.feedMapWriteChain = this.feedMapWriteChain
      .then(async () => {
        await fsp.mkdir(this.cacheDir, { recursive: true });
        const payload = Object.fromEntries(this.feedStorageKeys.entries());
        const tmp = `${this.feedMapPath()}.${process.pid}.${Date.now()}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(payload), 'utf8');
        await fsp.rename(tmp, this.feedMapPath());
      })
      .catch(() => {
        // Non-fatal: in-memory map remains valid
      });
    await this.feedMapWriteChain;
    return key;
  }

  private sanitizeKey(key: string): string {
    return key.replace(/[^a-zA-Z0-9._-]/g, '_');
  }

  private storageDir(storageKey: string): string {
    return path.join(this.cacheDir, this.sanitizeKey(storageKey));
  }

  private metaPath(storageKey: string): string {
    return path.join(this.storageDir(storageKey), 'meta.json');
  }

  private staticDir(storageKey: string): string {
    return path.join(this.storageDir(storageKey), 'static');
  }

  private tripsDir(storageKey: string): string {
    return path.join(this.storageDir(storageKey), 'trips');
  }

  private stopsDir(storageKey: string): string {
    return path.join(this.storageDir(storageKey), 'stops');
  }

  private async resolveReadKey(feedId: string, url?: string): Promise<string> {
    await this.ensureFeedMapLoaded();
    const mapped = url ? storageKeyForGtfsUrl(url) : this.feedStorageKeys.get(feedId);
    if (mapped) {
      if (fs.existsSync(this.metaPath(mapped))) return mapped;
      // Smooth fallback to legacy per-feed directory if it exists and shared URL dir isn't populated yet
      if (fs.existsSync(this.metaPath(feedId))) return feedId;
      return mapped;
    }
    return feedId;
  }

  async readMeta(feedId: string, url?: string): Promise<FeedDiskMeta | null> {
    if (!this.enabled) return null;
    const key = await this.resolveReadKey(feedId, url);
    const mem = this.metaCache.get(key);
    if (mem) return mem;
    try {
      const raw = await fsp.readFile(this.metaPath(key), 'utf8');
      const parsed = JSON.parse(raw) as FeedDiskMeta;
      if (parsed && parsed.bucketCount === BUCKET_COUNT) {
        this.metaCache.set(key, parsed);
        return parsed;
      }
    } catch {
      // Cache miss
    }
    return null;
  }

  private async writeMeta(storageKey: string, meta: FeedDiskMeta): Promise<void> {
    await fsp.mkdir(this.storageDir(storageKey), { recursive: true });
    const tmp = `${this.metaPath(storageKey)}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(meta), 'utf8');
    await fsp.rename(tmp, this.metaPath(storageKey));
    this.metaCache.set(storageKey, meta);
  }

  /**
   * Performs a lightweight HTTP HEAD check when TTL expires to confirm if remote GTFS ZIP changed.
   */
  async fetchRemoteMetadata(
    url: string,
    headers: Record<string, string> = {},
  ): Promise<{ etag?: string; lastModified?: string; contentLength?: string }> {
    try {
      const ctrl = new AbortController();
      const timeout = setTimeout(() => ctrl.abort(), 3_500);
      try {
        const res = await fetch(url, {
          method: 'HEAD',
          headers: { 'User-Agent': 'GlobalTransit3D/1.0', ...headers },
          signal: ctrl.signal,
        });
        if (!res.ok) return {};
        return {
          etag: res.headers.get('etag') || undefined,
          lastModified: res.headers.get('last-modified') || undefined,
          contentLength: res.headers.get('content-length') || undefined,
        };
      } finally {
        clearTimeout(timeout);
      }
    } catch {
      return {};
    }
  }

  private async ensureMetaStillFresh(
    storageKey: string,
    meta: FeedDiskMeta,
    url: string,
    headers: Record<string, string>,
  ): Promise<boolean> {
    if (meta.url !== url) return false;
    if (Date.now() - meta.indexedAt < this.ttlMs) return true;

    // Only verify via lightweight HEAD request if we actually have a prior remote validator
    if (!meta.etag && !meta.lastModified && !meta.contentLength) return false;
    const remote = await this.fetchRemoteMetadata(url, headers);
    const sameEtag = Boolean(meta.etag && remote.etag && meta.etag === remote.etag);
    const sameLmLen = Boolean(
      meta.lastModified &&
        remote.lastModified &&
        meta.lastModified === remote.lastModified &&
        (!meta.contentLength || !remote.contentLength || meta.contentLength === remote.contentLength),
    );
    if (sameEtag || sameLmLen) {
      await this.writeMeta(storageKey, { ...meta, indexedAt: Date.now() });
      return true;
    }
    return false;
  }

  async loadStaticFiles(
    feedId: string,
    url: string,
    wantedFiles: string[],
    headers: Record<string, string> = {},
  ): Promise<Map<string, string> | null> {
    if (!this.enabled) return null;
    await this.rememberFeedUrlKey(feedId, url);
    const storageKey = await this.resolveReadKey(feedId, url);
    const meta = await this.readMeta(feedId, url);
    if (!meta?.staticReady) return null;
    const fresh = await this.ensureMetaStillFresh(storageKey, meta, url, headers);
    if (!fresh) return null;

    const dir = this.staticDir(storageKey);
    const result = new Map<string, string>();
    try {
      await Promise.all(
        wantedFiles.map(async (name) => {
          const filePath = path.join(dir, path.basename(name));
          if (!fs.existsSync(filePath)) return;
          const content = await fsp.readFile(filePath, 'utf8');
          if (content.length > 0) result.set(name, content);
        }),
      );
      return result.has('stops.txt') && result.has('trips.txt') ? result : null;
    } catch {
      return null;
    }
  }

  async saveStaticFiles(
    feedId: string,
    url: string,
    files: Map<string, string>,
    headers: Record<string, string> = {},
  ): Promise<void> {
    if (!this.enabled || files.size === 0) return;
    try {
      const storageKey = await this.rememberFeedUrlKey(feedId, url);
      const dir = this.staticDir(storageKey);
      await fsp.mkdir(dir, { recursive: true });
      await Promise.all(
        Array.from(files.entries()).map(([name, content]) =>
          fsp.writeFile(path.join(dir, path.basename(name)), content, 'utf8'),
        ),
      );
      const prev = await this.readMeta(feedId, url);
      const remote = await this.fetchRemoteMetadata(url, headers);
      const urlChanged = Boolean(prev && prev.url !== url);
      await this.writeMeta(storageKey, {
        feedId: storageKey,
        url,
        etag: remote.etag ?? prev?.etag,
        lastModified: remote.lastModified ?? prev?.lastModified,
        contentLength: remote.contentLength ?? prev?.contentLength,
        indexedAt: Date.now(),
        staticReady: true,
        stopTimesReady: urlChanged ? false : Boolean(prev?.stopTimesReady),
        bucketCount: BUCKET_COUNT,
        rowCount: prev?.rowCount,
      });
    } catch {
      // Disk write failure must not impact live API responses
    }
  }

  /**
   * Streams `stop_times.txt` once and shards rows into 64 `trips` buckets and 64 `stops` buckets
   * so any subsequent trip or stop lookup reads only one ~500 KB file in < 5ms.
   */
  async ensureStopTimesIndexed(
    feedId: string,
    url: string,
    headers: Record<string, string> = {},
  ): Promise<boolean> {
    if (!this.enabled || !url || url.startsWith('http://localhost')) return false;

    const urlStorageKey = await this.rememberFeedUrlKey(feedId, url);
    const existingKey = await this.resolveReadKey(feedId, url);
    const existingMeta = await this.readMeta(feedId, url);
    if (existingMeta?.stopTimesReady) {
      const fresh = await this.ensureMetaStillFresh(existingKey, existingMeta, url, headers);
      if (fresh) return true;
    }

    const inflight = this.inFlightIndex.get(urlStorageKey);
    if (inflight) return inflight;

    const task = (async () => {
      const baseDir = this.storageDir(urlStorageKey);
      const tmpTrips = path.join(baseDir, '.tmp_trips');
      const tmpStops = path.join(baseDir, '.tmp_stops');
      try {
        await fsp.rm(tmpTrips, { recursive: true, force: true });
        await fsp.rm(tmpStops, { recursive: true, force: true });
        await fsp.mkdir(tmpTrips, { recursive: true });
        await fsp.mkdir(tmpStops, { recursive: true });

        const tripBufs = new Map<string, string[]>();
        const stopBufs = new Map<string, string[]>();
        const openFds = new Map<string, number>();
        let bufferedRows = 0;

        const writeBucket = (dirPath: string, bucket: string, lines: string[]) => {
          if (lines.length === 0) return;
          const filePath = path.join(dirPath, `b_${bucket}.tsv`);
          let fd = openFds.get(filePath);
          if (fd === undefined) {
            fd = fs.openSync(filePath, 'a');
            openFds.set(filePath, fd);
          }
          fs.writeSync(fd, lines.join(''), null, 'utf8');
          lines.length = 0;
        };

        const flushBuckets = () => {
          for (const [b, lines] of tripBufs) writeBucket(tmpTrips, b, lines);
          for (const [b, lines] of stopBufs) writeBucket(tmpStops, b, lines);
          bufferedRows = 0;
        };

        let tripCol = -1;
        let stopCol = -1;
        let seqCol = -1;
        let arrCol = -1;
        let depCol = -1;
        let rowCount = 0;

        let completed = false;
        try {
          completed = await streamZipEntryLines(
            url,
            'stop_times.txt',
            (line, lineIdx) => {
              if (lineIdx === 0) {
                const cleaned = line.charCodeAt(0) === 0xfeff ? line.slice(1) : line;
                const cols = parseCsvLine(cleaned).map((h) => h.trim());
                tripCol = cols.indexOf('trip_id');
                stopCol = cols.indexOf('stop_id');
                seqCol = cols.indexOf('stop_sequence');
                arrCol = cols.indexOf('arrival_time');
                depCol = cols.indexOf('departure_time');
                return tripCol >= 0 && stopCol >= 0;
              }
              const cols = parseCsvLine(line);
              const rawTrip = cols[tripCol];
              const rawStop = cols[stopCol];
              if (!rawTrip || !rawStop) return;
              const tripId = sanitizeTsvField(rawTrip);
              const stopId = sanitizeTsvField(rawStop);
              if (!tripId || !stopId) return;

              const seqNum = seqCol >= 0 ? Number(cols[seqCol]) : NaN;
              const seqStr = Number.isFinite(seqNum) ? String(seqNum) : String(rowCount + 1);
              const rawTime = (cols[arrCol] || cols[depCol] || '').trim();
              const arrSec = rawTime ? parseClockSeconds(rawTime) : undefined;
              const secStr = arrSec !== undefined ? String(arrSec) : '';

              const tb = fnv1aBucket(tripId);
              let tArr = tripBufs.get(tb);
              if (!tArr) {
                tArr = [];
                tripBufs.set(tb, tArr);
              }
              tArr.push(`${tripId}\t${stopId}\t${seqStr}\t${secStr}\n`);

              const sb = fnv1aBucket(stopId);
              let sArr = stopBufs.get(sb);
              if (!sArr) {
                sArr = [];
                stopBufs.set(sb, sArr);
              }
              sArr.push(`${stopId}\t${tripId}\t${seqStr}\t${secStr}\n`);

              rowCount++;
              bufferedRows++;
              if (bufferedRows >= FLUSH_BATCH_ROWS) {
                flushBuckets();
              }
            },
            headers,
            60_000,
          );

          flushBuckets();
        } finally {
          for (const fd of openFds.values()) {
            try {
              fs.closeSync(fd);
            } catch {
              // Ignore close errors
            }
          }
          openFds.clear();
        }
        if (!completed || rowCount === 0) {
          await fsp.rm(tmpTrips, { recursive: true, force: true });
          await fsp.rm(tmpStops, { recursive: true, force: true });
          return false;
        }

        const finalTrips = this.tripsDir(urlStorageKey);
        const finalStops = this.stopsDir(urlStorageKey);
        await fsp.rm(finalTrips, { recursive: true, force: true });
        await fsp.rm(finalStops, { recursive: true, force: true });
        await fsp.rename(tmpTrips, finalTrips);
        await fsp.rename(tmpStops, finalStops);

        const prev = await this.readMeta(feedId, url);
        const remote = await this.fetchRemoteMetadata(url, headers);
        await this.writeMeta(urlStorageKey, {
          feedId: urlStorageKey,
          url,
          etag: remote.etag ?? prev?.etag,
          lastModified: remote.lastModified ?? prev?.lastModified,
          contentLength: remote.contentLength ?? prev?.contentLength,
          indexedAt: Date.now(),
          staticReady: Boolean(prev?.staticReady),
          stopTimesReady: true,
          bucketCount: BUCKET_COUNT,
          rowCount,
        });
        return true;
      } catch {
        await fsp.rm(tmpTrips, { recursive: true, force: true }).catch(() => undefined);
        await fsp.rm(tmpStops, { recursive: true, force: true }).catch(() => undefined);
        return false;
      } finally {
        this.inFlightIndex.delete(urlStorageKey);
      }
    })();

    this.inFlightIndex.set(urlStorageKey, task);
    return task;
  }

  async isStopTimesReady(feedId: string, url: string): Promise<boolean> {
    if (!this.enabled) return false;
    await this.rememberFeedUrlKey(feedId, url);
    const meta = await this.readMeta(feedId, url);
    return Boolean(meta?.stopTimesReady && meta.url === url);
  }

  async lookupTripStops(feedId: string, tripId: string): Promise<DiskStopTimeEntry[] | null> {
    if (!this.enabled || !tripId) return null;
    const storageKey = await this.resolveReadKey(feedId);
    const meta = await this.readMeta(feedId);
    if (!meta?.stopTimesReady) return null;

    const bucketPath = path.join(this.tripsDir(storageKey), `b_${fnv1aBucket(tripId)}.tsv`);
    try {
      const content = await fsp.readFile(bucketPath, 'utf8');
      const prefix = `${tripId}\t`;
      const rows: DiskStopTimeEntry[] = [];
      let pos = 0;
      while (pos < content.length) {
        const nl = content.indexOf('\n', pos);
        const end = nl === -1 ? content.length : nl;
        const line = content.slice(pos, end);
        pos = nl === -1 ? content.length : nl + 1;
        if (!line.startsWith(prefix)) continue;
        const t1 = line.indexOf('\t', prefix.length);
        if (t1 < 0) continue;
        const t2 = line.indexOf('\t', t1 + 1);
        if (t2 < 0) continue;
        const stopId = line.slice(prefix.length, t1);
        const sequence = Number(line.slice(t1 + 1, t2));
        const secRaw = line.slice(t2 + 1);
        rows.push({
          stopId,
          sequence: Number.isFinite(sequence) ? sequence : rows.length + 1,
          arrivalSec: secRaw ? Number(secRaw) : undefined,
        });
      }
      rows.sort((a, b) => a.sequence - b.sequence);
      return rows;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return [];
      }
      return null;
    }
  }

  async lookupBatchTripStops(
    feedId: string,
    tripIds: Set<string>,
  ): Promise<Map<string, DiskStopTimeEntry[]> | null> {
    if (!this.enabled || tripIds.size === 0) return null;
    const storageKey = await this.resolveReadKey(feedId);
    const meta = await this.readMeta(feedId);
    if (!meta?.stopTimesReady) return null;

    const byBucket = new Map<string, Set<string>>();
    for (const tid of tripIds) {
      const b = fnv1aBucket(tid);
      let set = byBucket.get(b);
      if (!set) {
        set = new Set<string>();
        byBucket.set(b, set);
      }
      set.add(tid);
    }

    const out = new Map<string, DiskStopTimeEntry[]>();
    try {
      await Promise.all(
        Array.from(byBucket.entries()).map(async ([bucket, wantedTrips]) => {
          const bucketPath = path.join(this.tripsDir(storageKey), `b_${bucket}.tsv`);
          let content = '';
          try {
            content = await fsp.readFile(bucketPath, 'utf8');
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw err;
          }
          let pos = 0;
          while (pos < content.length) {
            const nl = content.indexOf('\n', pos);
            const end = nl === -1 ? content.length : nl;
            const line = content.slice(pos, end);
            pos = nl === -1 ? content.length : nl + 1;
            const t0 = line.indexOf('\t');
            if (t0 <= 0) continue;
            const tid = line.slice(0, t0);
            if (!wantedTrips.has(tid)) continue;
            const t1 = line.indexOf('\t', t0 + 1);
            if (t1 < 0) continue;
            const t2 = line.indexOf('\t', t1 + 1);
            if (t2 < 0) continue;
            const stopId = line.slice(t0 + 1, t1);
            const sequence = Number(line.slice(t1 + 1, t2));
            const secRaw = line.slice(t2 + 1);
            let list = out.get(tid);
            if (!list) {
              list = [];
              out.set(tid, list);
            }
            list.push({
              stopId,
              sequence: Number.isFinite(sequence) ? sequence : list.length + 1,
              arrivalSec: secRaw ? Number(secRaw) : undefined,
            });
          }
        }),
      );
      for (const list of out.values()) {
        list.sort((a, b) => a.sequence - b.sequence);
      }
      return out;
    } catch {
      return null;
    }
  }

  async lookupStopsArrivals(
    feedId: string,
    stopIds: Set<string>,
  ): Promise<Map<string, Map<string, DiskStopArrivalEntry>> | null> {
    if (!this.enabled || stopIds.size === 0) return null;
    const storageKey = await this.resolveReadKey(feedId);
    const meta = await this.readMeta(feedId);
    if (!meta?.stopTimesReady) return null;

    const byBucket = new Map<string, Set<string>>();
    for (const sid of stopIds) {
      const b = fnv1aBucket(sid);
      let set = byBucket.get(b);
      if (!set) {
        set = new Set<string>();
        byBucket.set(b, set);
      }
      set.add(sid);
    }

    const out = new Map<string, Map<string, DiskStopArrivalEntry>>();
    for (const sid of stopIds) {
      out.set(sid, new Map<string, DiskStopArrivalEntry>());
    }

    try {
      await Promise.all(
        Array.from(byBucket.entries()).map(async ([bucket, wantedStops]) => {
          const bucketPath = path.join(this.stopsDir(storageKey), `b_${bucket}.tsv`);
          let content = '';
          try {
            content = await fsp.readFile(bucketPath, 'utf8');
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code === 'ENOENT') return;
            throw err;
          }
          let pos = 0;
          while (pos < content.length) {
            const nl = content.indexOf('\n', pos);
            const end = nl === -1 ? content.length : nl;
            const line = content.slice(pos, end);
            pos = nl === -1 ? content.length : nl + 1;
            const t0 = line.indexOf('\t');
            if (t0 <= 0) continue;
            const sid = line.slice(0, t0);
            if (!wantedStops.has(sid)) continue;
            const map = out.get(sid);
            if (!map) continue;
            const t1 = line.indexOf('\t', t0 + 1);
            if (t1 < 0) continue;
            const t2 = line.indexOf('\t', t1 + 1);
            if (t2 < 0) continue;
            const tid = line.slice(t0 + 1, t1);
            if (!tid || map.has(tid)) continue;
            const seqNum = Number(line.slice(t1 + 1, t2));
            const secRaw = line.slice(t2 + 1);
            if (!secRaw) continue;
            const sec = Number(secRaw);
            if (!Number.isFinite(sec)) continue;
            map.set(tid, {
              sec,
              seq: Number.isFinite(seqNum) ? seqNum : undefined,
            });
          }
        }),
      );
      return out;
    } catch {
      return null;
    }
  }
}
