import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildCompactGtfsIndex,
  computeGtfsPathwayTime,
  computeStationAccessPathway,
  parseCsvLine,
} from '../utils/gtfsParser.js';
import {
  extractFromZipBuffer,
  fetchSelectiveZipEntries,
} from '../utils/zipSelectiveExtractor.js';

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

describe('ZIP selective extraction & GTFS CSV parser', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('parses quoted CSV fields with commas and escaped quotes', () => {
    expect(parseCsvLine('4U,"Piazza Vittorio, Torino","Falchera ""Nord"""')).toEqual([
      '4U',
      'Piazza Vittorio, Torino',
      'Falchera "Nord"',
    ]);
  });

  it('extracts wanted GTFS files from ZIP buffer while skipping stop_times.txt', () => {
    const zip = createTestZipBuffer([
      {
        name: 'routes.txt',
        content: '\uFEFFroute_id,route_short_name,route_long_name\r\n4U,4,"Drosso - Falchera"\r\n',
      },
      {
        name: 'stop_times.txt',
        content: 'trip_id,stop_id\n' + 'IGNORE_ROW\n'.repeat(1000),
      },
      {
        name: 'stops.txt',
        content: 'stop_id,stop_name,stop_lat,stop_lon\n101,"Porta Nuova",45.0625,7.6785\n',
        storeOnly: true,
      },
    ]);

    const extracted = extractFromZipBuffer(zip, new Set(['routes.txt', 'stops.txt']));
    expect(extracted.has('stop_times.txt')).toBe(false);
    expect(extracted.get('stops.txt')).toContain('Porta Nuova');

    const index = buildCompactGtfsIndex(extracted);
    expect(index.routes.get('4U')).toEqual({
      shortName: '4',
      longName: 'Drosso - Falchera',
    });
    expect(index.stops.get('101')).toEqual({
      name: 'Porta Nuova',
      lat: 45.0625,
      lon: 7.6785,
    });
  });

  it('supports both HTTP 206 Range extraction and HTTP 200 streaming extraction', async () => {
    const zip = createTestZipBuffer([
      { name: 'routes.txt', content: 'route_id,route_short_name,route_long_name\n2U,2,Linea 2\n' },
      { name: 'stop_times.txt', content: 'massive_ignored_payload_'.repeat(500) },
      { name: 'stops.txt', content: 'stop_id,stop_name,stop_lat,stop_lon\n10,Garibaldi,45.07,7.68\n' },
    ]);

    // 1. Mock HTTP 206 Range server
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      const rangeHeader = (init?.headers as Record<string, string>)?.Range;
      const match = rangeHeader?.match(/bytes=(\d+)-(\d+)/);
      if (match) {
        const start = Number(match[1]);
        const end = Math.min(zip.length - 1, Number(match[2]));
        const slice = zip.subarray(start, end + 1);
        return new Response(slice, {
          status: 206,
          headers: { 'Content-Range': `bytes ${start}-${end}/${zip.length}` },
        });
      }
      return new Response(zip, { status: 200 });
    });

    const rangeResult = await fetchSelectiveZipEntries('https://mock.test/gtfs.zip', [
      'routes.txt',
      'stops.txt',
    ]);
    expect(rangeResult.get('routes.txt')).toContain('2U,2,Linea 2');
    expect(rangeResult.get('stops.txt')).toContain('Garibaldi');

    // 2. Mock HTTP 200 non-Range streaming server (like Drupal)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          // Deliver in small 64-byte chunks to exercise chunk boundary handling
          for (let i = 0; i < zip.length; i += 64) {
            controller.enqueue(zip.subarray(i, Math.min(zip.length, i + 64)));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    });

    const streamResult = await fetchSelectiveZipEntries('https://mock-stream.test/gtfs.zip', [
      'routes.txt',
      'stops.txt',
    ]);
    expect(streamResult.get('routes.txt')).toContain('2U,2,Linea 2');
    expect(streamResult.get('stops.txt')).toContain('Garibaldi');
  });

  it('preserves Latin-1 accented Italian station names (e.g. Ciriè) and platform_code across chunked streams', async () => {
    const latin1Stops = Buffer.from(
      'stop_id,stop_code,stop_name,stop_lat,stop_lon,platform_code\nCIRIE,00601,Ciriè,45.2336,7.6012,3\nSANTHIA,00602,Santhià,45.367,8.172,\n',
      'latin1',
    );
    const zip = createTestZipBuffer([{ name: 'stops.txt', content: latin1Stops, storeOnly: true }]);

    const bufExtracted = extractFromZipBuffer(zip, new Set(['stops.txt']));
    const bufIdx = buildCompactGtfsIndex(bufExtracted);
    expect(bufIdx.stops.get('CIRIE')?.name).toBe('Ciriè');
    expect(bufIdx.stops.get('CIRIE')?.platformCode).toBe('3');
    expect(bufIdx.stops.get('SANTHIA')?.name).toBe('Santhià');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < zip.length; i += 19) {
            controller.enqueue(zip.subarray(i, Math.min(zip.length, i + 19)));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    });

    const streamExtracted = await fetchSelectiveZipEntries('https://mock-latin1.test/gtfs.zip', [
      'stops.txt',
    ]);
    const streamIdx = buildCompactGtfsIndex(streamExtracted);
    expect(streamIdx.stops.get('CIRIE')?.name).toBe('Ciriè');
    expect(streamIdx.stops.get('SANTHIA')?.name).toBe('Santhià');
  });

  it('parses GTFS levels.txt and pathways.txt and computes Dijkstra shortest indoor traversal', () => {
    const files = new Map<string, string>([
      [
        'stops.txt',
        [
          'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,level_id,platform_code',
          'ST_HUB,Torino Porta Susa,45.0718,7.6656,1,,,',
          'ENT_NORTH,Ingresso Corso Bolzano,45.0725,7.6660,2,ST_HUB,L0,',
          'ENT_SOUTH,Ingresso Corso Inghilterra,45.0709,7.6648,2,ST_HUB,L0,',
          'MEZZ,Atrio Biglietteria,45.0718,7.6656,3,ST_HUB,L_1,',
          'PLAT_M1,Banchina Metro M1,45.0719,7.6657,0,ST_HUB,L_2,M1',
          'PLAT_FS2,Binario 2,45.0717,7.6654,0,ST_HUB,L_1,2',
        ].join('\n'),
      ],
      [
        'levels.txt',
        ['level_id,level_index,level_name', 'L0,0,Strada', 'L_1,-1,Mezzanino / Binari', 'L_2,-2,Banchina M1'].join('\n'),
      ],
      [
        'pathways.txt',
        [
          'pathway_id,from_stop_id,to_stop_id,pathway_mode,is_bidirectional,length,traversal_time',
          'p1,ENT_NORTH,MEZZ,4,1,24,32',
          'p2,ENT_SOUTH,MEZZ,2,1,30,48',
          'p3,MEZZ,PLAT_M1,6,1,6,10',
          'p4,MEZZ,PLAT_FS2,1,1,75,62',
          // Direct one-way exit gate from PLAT_M1 directly to MEZZ (faster exit only)
          'p5,PLAT_M1,ENT_NORTH,7,0,40,28',
        ].join('\n'),
      ],
      ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nM1,M1,Fermi-Bengasi,1\n'],
      ['trips.txt', 'trip_id,route_id,direction_id\nt1,M1,0\n'],
    ]);

    const idx = buildCompactGtfsIndex(files);
    expect(idx.levels?.get('L_2')?.index).toBe(-2);
    expect(idx.stationEntrances?.get('ST_HUB')).toEqual(['ENT_NORTH', 'ENT_SOUTH']);

    // Closest to north street point should choose ENT_NORTH -> MEZZ (32s) + MEZZ -> PLAT_M1 (10s) = 42s
    const northEntry = computeStationAccessPathway(idx, 'PLAT_M1', 45.0726, 7.6661, 'entry');
    expect(northEntry).not.toBeNull();
    expect(northEntry!.durationSec).toBe(42);
    expect(northEntry!.fromNodeId).toBe('ENT_NORTH');
    expect(northEntry!.source).toBe('gtfs_pathways');

    // Exiting PLAT_M1 to ENT_NORTH uses the faster directional exit gate (28s)
    const northExit = computeStationAccessPathway(idx, 'PLAT_M1', 45.0726, 7.6661, 'exit');
    expect(northExit?.durationSec).toBe(28);

    // Interchange between Metro M1 platform and Rail track 2 via Mezzanino = 10 + 62 = 72s
    const transfer = computeGtfsPathwayTime(idx, 'PLAT_M1', 'PLAT_FS2');
    expect(transfer?.durationSec).toBe(72);
    expect(transfer?.distanceMeters).toBe(81);
  });
});
