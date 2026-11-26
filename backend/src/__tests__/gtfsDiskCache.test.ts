import fs from 'node:fs';
import fsp from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import type { TransitFeedConfig } from '../config/transitFeeds.js';
import {
  DEFAULT_GTFS_CACHE_DIR,
  GtfsDiskCache,
  storageKeyForGtfsUrl,
} from '../services/gtfsDiskCache.js';
import { buildCompactGtfsIndex, queryStopsInBBoxFromIndex } from '../utils/gtfsParser.js';
import { RouteGeometryService } from '../services/routeGeometryService.js';
import { RouteService } from '../services/routeService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import { streamZipEntryLines } from '../utils/zipSelectiveExtractor.js';

function createTestZipBuffer(
  files: Array<{ name: string; content: string | Buffer; storeOnly?: boolean }>,
): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const f of files) {
    const nameBuf = Buffer.from(f.name, 'utf8');
    const rawBuf = Buffer.isBuffer(f.content) ? f.content : Buffer.from(f.content, 'utf8');
    const method = f.storeOnly ? 0 : 8;
    const compBuf = f.storeOnly ? rawBuf : zlib.deflateRawSync(rawBuf);

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(compBuf.length, 18);
    lh.writeUInt32LE(rawBuf.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(lh, nameBuf, compBuf);
    cdParts.push(cd, nameBuf);
    offset += lh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

function makeSampleGtfsZip(version: 'v1' | 'v2'): Buffer {
  const headsign = version === 'v1' ? 'Falchera' : 'Settimo';
  const arrTime3 = version === 'v1' ? '12:15:00' : '12:25:00';
  return createTestZipBuffer([
    {
      name: 'agency.txt',
      content: 'agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT,https://www.gtt.to.it,Europe/Rome\n',
    },
    {
      name: 'routes.txt',
      content: 'route_id,route_short_name,route_long_name,route_type,route_color\n4U,4,Drosso - Falchera,0,EE0000\n',
    },
    {
      name: 'stops.txt',
      content: [
        'stop_id,stop_name,stop_lat,stop_lon',
        'S1,"Porta Nuova",45.0625,7.6785',
        'S2,"Castello",45.0709,7.6857',
        'S3,"Stura",45.1050,7.7200',
      ].join('\n'),
    },
    {
      name: 'trips.txt',
      content: [
        'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id',
        `4U,SVC1,T100,"${headsign}",0,SH1`,
        '4U,SVC1,T200,"Drosso",1,SH1',
      ].join('\n'),
    },
    {
      name: 'shapes.txt',
      content: [
        'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence',
        'SH1,45.0625,7.6785,1',
        'SH1,45.0709,7.6857,2',
        'SH1,45.1050,7.7200,3',
      ].join('\n'),
    },
    {
      name: 'stop_times.txt',
      content: [
        'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
        'T100,12:00:00,12:00:00,S1,1',
        'T100,12:07:00,12:07:00,S2,2',
        `T100,${arrTime3},${arrTime3},S3,3`,
        'T200,13:00:00,13:00:00,S3,1',
        'T200,13:10:00,13:10:00,S1,2',
      ].join('\n'),
    },
  ]);
}

async function startRangeZipServer(initialZip: Buffer, initialEtag: string) {
  let currentZip = initialZip;
  let currentEtag = initialEtag;
  let headCount = 0;
  let getCount = 0;

  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      headCount++;
      res.writeHead(200, {
        'Content-Type': 'application/zip',
        'Content-Length': String(currentZip.length),
        'Accept-Ranges': 'bytes',
        ETag: currentEtag,
      });
      res.end();
      return;
    }

    getCount++;
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(-?\d+)-(\d*)$/.exec(range.trim());
      if (m) {
        let start = 0;
        let end = currentZip.length - 1;
        if (m[1].startsWith('-')) {
          const suffix = Number(m[1].slice(1));
          start = Math.max(0, currentZip.length - suffix);
        } else {
          start = Number(m[1]);
          if (m[2]) end = Math.min(currentZip.length - 1, Number(m[2]));
        }
        const chunk = currentZip.subarray(start, end + 1);
        res.writeHead(206, {
          'Content-Type': 'application/zip',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${currentZip.length}`,
          'Content-Length': String(chunk.length),
          ETag: currentEtag,
        });
        res.end(chunk);
        return;
      }
    }

    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Accept-Ranges': 'bytes',
      'Content-Length': String(currentZip.length),
      ETag: currentEtag,
    });
    res.end(currentZip);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind server');
  return {
    url: `http://127.0.0.1:${addr.port}/gtfs.zip`,
    setPayload(nextZip: Buffer, nextEtag: string) {
      currentZip = nextZip;
      currentEtag = nextEtag;
    },
    counts: () => ({ headCount, getCount }),
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe('GtfsDiskCache & RouteService disk index integration', () => {
  const tempDirs: string[] = [];
  const servers: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    while (servers.length > 0) {
      const srv = servers.pop();
      if (srv) await srv.close();
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir) await fsp.rm(dir, { recursive: true, force: true });
    }
  });

  it('shards stop_times into buckets for fast trip, batch, and stop lookups', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-disk-cache-'));
    tempDirs.push(tmpDir);

    const srv = await startRangeZipServer(makeSampleGtfsZip('v1'), '"etag-v1"');
    servers.push(srv);

    const cache = new GtfsDiskCache({
      cacheDir: tmpDir,
      enabled: true,
      ttlMs: 60_000,
    });

    const indexed = await cache.ensureStopTimesIndexed('torino-test', srv.url);
    expect(indexed).toBe(true);
    expect(srv.counts().getCount).toBeGreaterThan(0);

    const tripRows = await cache.lookupTripStops('torino-test', 'T100');
    expect(tripRows).toEqual([
      { stopId: 'S1', sequence: 1, arrivalSec: 12 * 3600 },
      { stopId: 'S2', sequence: 2, arrivalSec: 12 * 3600 + 7 * 60 },
      { stopId: 'S3', sequence: 3, arrivalSec: 12 * 3600 + 15 * 60 },
    ]);

    const batch = await cache.lookupBatchTripStops('torino-test', new Set(['T100', 'T200']));
    expect(batch?.get('T100')?.length).toBe(3);
    expect(batch?.get('T200')?.map((r) => r.stopId)).toEqual(['S3', 'S1']);

    const stopArrivals = await cache.lookupStopsArrivals('torino-test', new Set(['S1', 'S3']));
    expect(stopArrivals?.get('S1')?.get('T100')?.sec).toBe(12 * 3600);
    expect(stopArrivals?.get('S3')?.get('T100')?.sec).toBe(12 * 3600 + 15 * 60);
    expect(stopArrivals?.get('S3')?.get('T200')?.sec).toBe(13 * 3600);
  });

  it('reuses static cache while ETag matches and invalidates when ETag changes after TTL', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-etag-cache-'));
    tempDirs.push(tmpDir);

    const srv = await startRangeZipServer(makeSampleGtfsZip('v1'), '"etag-v1"');
    servers.push(srv);

    const cache = new GtfsDiskCache({
      cacheDir: tmpDir,
      enabled: true,
      ttlMs: 1, // Trigger remote HEAD check on subsequent loads
    });

    await cache.saveStaticFiles(
      'feed-etag',
      srv.url,
      new Map([
        ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nS1,Porta Nuova,45.06,7.67\n'],
        ['trips.txt', 'trip_id\nT100\n'],
      ]),
    );
    await cache.ensureStopTimesIndexed('feed-etag', srv.url);

    await new Promise((r) => setTimeout(r, 15));
    const getsBeforeHit = srv.counts().getCount;

    // ETag is still "etag-v1" -> HEAD validates freshness with 0 ZIP GET downloads
    const cachedStatic = await cache.loadStaticFiles('feed-etag', srv.url, ['stops.txt', 'trips.txt']);
    expect(cachedStatic?.get('trips.txt')).toContain('T100');
    expect(srv.counts().getCount).toBe(getsBeforeHit);

    // Server updates GTFS archive + ETag -> HEAD detects change & invalidates old index
    srv.setPayload(makeSampleGtfsZip('v2'), '"etag-v2"');
    await new Promise((r) => setTimeout(r, 15));

    const invalidated = await cache.loadStaticFiles('feed-etag', srv.url, ['stops.txt', 'trips.txt']);
    expect(invalidated).toBeNull();

    const reindexed = await cache.ensureStopTimesIndexed('feed-etag', srv.url);
    expect(reindexed).toBe(true);
    const updatedRows = await cache.lookupTripStops('feed-etag', 'T100');
    expect(updatedRows?.[2]?.arrivalSec).toBe(12 * 3600 + 25 * 60);
  });

  it('serves RouteService getVehicleRoute from disk cache across service restarts without network ZIP fetches', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-routesvc-cache-'));
    tempDirs.push(tmpDir);

    const srv = await startRangeZipServer(makeSampleGtfsZip('v1'), '"etag-v1"');
    servers.push(srv);

    const feedCfg: TransitFeedConfig = {
      id: 'torino-disk-test',
      operator: 'GTT',
      city: 'Torino',
      providerType: 'gtfs-rt',
      url: 'http://127.0.0.1/vp.pb',
      defaultType: 'tram',
      staticGtfsUrl: srv.url,
      boundingBox: { minLat: 44.9, maxLat: 45.2, minLon: 7.5, maxLon: 7.8 },
    };

    const makeVehicle = () => ({
      id: 'torino-disk-test:V1',
      type: 'tram' as const,
      callsign: 'Tram 4 · V1',
      lat: 45.066,
      lon: 7.682,
      altitude: 0,
      speed: 20,
      heading: 0,
      updatedAt: Date.now(),
      meta: {
        operator: 'GTT',
        city: 'Torino',
        source: feedCfg.id,
        routeId: '4',
        rawRouteId: '4U',
        tripId: 'T100',
      },
    });

    const store1 = new InMemorySpatialStore(60_000);
    store1.upsert(makeVehicle());

    const diskCache1 = new GtfsDiskCache({ cacheDir: tmpDir, enabled: true });
    const svc1 = new RouteService(store1, [feedCfg], {
      diskCache: diskCache1,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });
    await svc1.prewarmFeeds([feedCfg.id]);

    const res1 = await svc1.getVehicleRoute('torino-disk-test:V1');
    expect(res1?.allStops.map((s) => s.id)).toEqual(['S1', 'S2', 'S3']);
    expect(res1?.shape.length).toBe(3);

    // Simulate a cold server restart with empty RAM caches pointing to same disk cache
    const getsAfterRestart = srv.counts().getCount;
    const headsAfterRestart = srv.counts().headCount;

    const store2 = new InMemorySpatialStore(60_000);
    store2.upsert(makeVehicle());

    const diskCache2 = new GtfsDiskCache({ cacheDir: tmpDir, enabled: true });
    const svc2 = new RouteService(store2, [feedCfg], {
      diskCache: diskCache2,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });
    const res2 = await svc2.getVehicleRoute('torino-disk-test:V1');

    expect(res2?.allStops.map((s) => s.name)).toEqual(['Porta Nuova', 'Castello', 'Stura']);
    expect(srv.counts().getCount).toBe(getsAfterRestart);
    expect(srv.counts().headCount).toBe(headsAfterRestart);
  });

  it('returns the complete daily stop schedule (including passed morning and late-night departures)', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-fullday-cache-'));
    tempDirs.push(tmpDir);

    const zip = createTestZipBuffer([
      {
        name: 'agency.txt',
        content: 'agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT,https://www.gtt.to.it,Europe/Rome\n',
      },
      {
        name: 'routes.txt',
        content: 'route_id,route_short_name,route_long_name,route_type\n13,13,Campanella - Gran Madre,0\n',
      },
      {
        name: 'stops.txt',
        content: 'stop_id,stop_code,stop_name,stop_lat,stop_lon\nS_XVIII,1298,"XVIII Dicembre",45.07429,7.6681\n',
      },
      {
        name: 'trips.txt',
        content: [
          'route_id,service_id,trip_id,trip_headsign,direction_id',
          '13,SVC,T_AM,"Gran Madre",0',
          '13,SVC,T_NOON,"Gran Madre",0',
          '13,SVC,T_PM,"Gran Madre",0',
          '13,SVC,T_LATE,"Gran Madre",0',
        ].join('\n'),
      },
      {
        name: 'stop_times.txt',
        content: [
          'trip_id,arrival_time,departure_time,stop_id,stop_sequence',
          'T_AM,05:30:00,05:30:00,S_XVIII,1',
          'T_NOON,12:15:00,12:15:00,S_XVIII,1',
          'T_PM,18:45:00,18:45:00,S_XVIII,1',
          'T_LATE,23:50:00,23:50:00,S_XVIII,1',
        ].join('\n'),
      },
    ]);

    const srv = await startRangeZipServer(zip, '"etag-fullday"');
    servers.push(srv);

    const feedCfg: TransitFeedConfig = {
      id: 'torino-fullday-test',
      operator: 'GTT',
      city: 'Torino',
      providerType: 'gtfs-rt',
      url: 'http://127.0.0.1/vp.pb',
      defaultType: 'tram',
      staticGtfsUrl: srv.url,
    };

    const svc = new RouteService(new InMemorySpatialStore(60_000), [feedCfg], {
      diskCache: new GtfsDiskCache({ cacheDir: tmpDir, enabled: true }),
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });
    await svc.prewarmFeeds([feedCfg.id]);

    const board = await svc.getStopArrivals('S_XVIII', { feedId: feedCfg.id });
    expect(board.arrivals.map((a) => a.tripId).sort()).toEqual([
      'T_AM',
      'T_LATE',
      'T_NOON',
      'T_PM',
    ]);
  });

  it('handles mid-stream TimeoutError cleanly in streamZipEntryLines without throwing unhandled stream error', async () => {
    const bigStopTimes = 'trip_id,stop_id\n' + 'T1,S1\n'.repeat(25_000);
    const zip = createTestZipBuffer([{ name: 'stop_times.txt', content: bigStopTimes }]);

    const server = http.createServer((req, res) => {
      const range = req.headers.range;
      if (!range) {
        res.writeHead(200, { 'Content-Length': String(zip.length) });
        res.end(zip);
        return;
      }
      const m = /^bytes=(\d+)-(\d+)$/.exec(range.trim());
      if (!m) {
        res.writeHead(416);
        res.end();
        return;
      }
      const start = Number(m[1]);
      const end = Math.min(zip.length - 1, Number(m[2]));
      const slice = zip.subarray(start, end + 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${zip.length}`,
        'Content-Length': String(slice.length),
      });
      // Stall intentionally when streaming the large compressed payload body
      if (start === 0 && end > 1) {
        res.write(slice.subarray(0, 16));
        return;
      }
      if (slice.length > 4000) {
        res.write(slice.subarray(0, 64));
        return;
      }
      res.end(slice);
    });

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Bind failed');
    servers.push({ close: () => new Promise<void>((resolve) => server.close(() => resolve())) });

    const ok = await streamZipEntryLines(
      `http://127.0.0.1:${addr.port}/slow.zip`,
      'stop_times.txt',
      () => {},
      {},
      120,
    );
    expect(ok).toBe(false);
  });

  it('deduplicates cache directory & indexing for feeds sharing the same staticGtfsUrl and uses canonical backend cache path', async () => {
    expect(DEFAULT_GTFS_CACHE_DIR.replace(/\\/g, '/').endsWith('/backend/.cache/gtfs')).toBe(true);
    const cacheDefault = new GtfsDiskCache({ enabled: true });
    expect(cacheDefault.cacheDir).toBe(process.env.GTFS_CACHE_DIR || DEFAULT_GTFS_CACHE_DIR);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-shared-url-'));
    tempDirs.push(tmpDir);

    const srv = await startRangeZipServer(makeSampleGtfsZip('v1'), '"etag-shared"');
    servers.push(srv);

    const cache1 = new GtfsDiskCache({ cacheDir: tmpDir, enabled: true, ttlMs: 60_000 });

    await cache1.saveStaticFiles(
      'nyc-mta-123456',
      srv.url,
      new Map([
        ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nS1,Porta Nuova,45.06,7.67\n'],
        ['trips.txt', 'trip_id\nT100\n'],
      ]),
    );

    const [okA, okB] = await Promise.all([
      cache1.ensureStopTimesIndexed('nyc-mta-123456', srv.url),
      cache1.ensureStopTimesIndexed('nyc-mta-ace', srv.url),
    ]);
    expect(okA).toBe(true);
    expect(okB).toBe(true);

    // Only one shared storage directory exists for both feeds
    const expectedKey = storageKeyForGtfsUrl(srv.url);
    const dirs = fs
      .readdirSync(tmpDir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
    expect(dirs).toEqual([expectedKey]);

    // Cold restart with a brand new GtfsDiskCache reads the persisted feed-url map for both feeds
    const getsBeforeColdRead = srv.counts().getCount;
    const cache2 = new GtfsDiskCache({ cacheDir: tmpDir, enabled: true, ttlMs: 60_000 });
    const staticB = await cache2.loadStaticFiles('nyc-mta-ace', srv.url, ['stops.txt', 'trips.txt']);
    expect(staticB?.get('trips.txt')).toContain('T100');

    const rowsA = await cache2.lookupTripStops('nyc-mta-123456', 'T100');
    const rowsB = await cache2.lookupTripStops('nyc-mta-ace', 'T100');
    expect(rowsA?.length).toBe(3);
    expect(rowsB).toEqual(rowsA);

    const stopArrB = await cache2.lookupStopsArrivals('nyc-mta-ace', new Set(['S1']));
    expect(stopArrB?.get('S1')?.get('T100')?.sec).toBe(12 * 3600);
    expect(srv.counts().getCount).toBe(getsBeforeColdRead);
  });

  it('stores gzipped .tsv.gz buckets and compiled binary index.v8.gz with spatial stopGrid', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-gzip-v8-'));
    tempDirs.push(tmpDir);

    const srv = await startRangeZipServer(makeSampleGtfsZip('v1'), '"etag-v8"');
    servers.push(srv);

    const cache = new GtfsDiskCache({ cacheDir: tmpDir, enabled: true, ttlMs: 60_000 });
    const rawIndex = buildCompactGtfsIndex(
      new Map([
        ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nS1,"Porta Nuova",45.0625,7.6785\nS2,"Castello",45.0709,7.6857\n'],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n4U,SVC1,T100,"Falchera",0,SH1\n'],
        ['shapes.txt', 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH1,45.0625,7.6785,1\nSH1,45.0709,7.6857,2\n'],
      ]),
    );
    await cache.saveCompiledIndex('torino-bin', srv.url, rawIndex);
    await cache.ensureStopTimesIndexed('torino-bin', srv.url);

    const key = storageKeyForGtfsUrl(srv.url);
    const feedPath = path.join(tmpDir, key);
    expect(fs.existsSync(path.join(feedPath, 'index.v8.gz'))).toBe(true);
    expect(fs.existsSync(path.join(feedPath, 'static'))).toBe(false);

    const tripBucketFiles = fs.readdirSync(path.join(feedPath, 'trips'));
    expect(tripBucketFiles.length).toBeGreaterThan(0);
    expect(tripBucketFiles.every((f) => f.endsWith('.tsv.gz'))).toBe(true);

    // Cold reload restores Float32Array shapes and stopGrid cleanly
    const cache2 = new GtfsDiskCache({ cacheDir: tmpDir, enabled: true, ttlMs: 60_000 });
    const loaded = await cache2.loadCompiledIndex('torino-bin', srv.url);
    expect(loaded).not.toBeNull();
    expect(loaded!.shapes.get('SH1')).toBeInstanceOf(Float32Array);
    expect(loaded!.stopGrid?.size).toBeGreaterThan(0);

    const hits = queryStopsInBBoxFromIndex(loaded!, 45.06, 45.075, 7.67, 7.69);
    expect(hits.map(([id]) => id).sort()).toEqual(['S1', 'S2']);

    const rows = await cache2.lookupTripStops('torino-bin', 'T100');
    expect(rows?.length).toBe(3);
  });
});
