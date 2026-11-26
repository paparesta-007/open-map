import { describe, expect, it } from 'vitest';
import { RouteGeometryService } from '../services/routeGeometryService.js';
import { deduplicateStationArrivals, RouteService } from '../services/routeService.js';
import type { ViaggiatrenoService, ViaggiatrenoTrainHint } from '../services/viaggiatrenoService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import { buildCompactGtfsIndex, getZonedDayInfo } from '../utils/gtfsParser.js';

function createBaseFeeds() {
  return [
    {
      id: 'torino-gtt',
      operator: 'GTT',
      city: 'Torino',
      url: 'http://localhost/gtt-vp.pb',
      tripUpdatesUrl: 'https://mock.test/gtt-tu.pb',
      staticGtfsUrl: 'https://mock.test/gtt-static.zip',
      defaultType: 'bus' as const,
      classify: (raw: string) => {
        const clean = raw.replace(/U$/i, '');
        if (clean === '4' || clean === '15') {
          return { type: 'tram' as const, cleanRoute: clean, callsign: `Tram ${clean}` };
        }
        if (clean === 'M1') {
          return { type: 'metro' as const, cleanRoute: 'M1', callsign: 'Metro M1' };
        }
        return { type: 'bus' as const, cleanRoute: clean, callsign: `Linea ${clean}` };
      },
    },
    {
      id: 'italia-trenitalia',
      operator: 'Trenitalia',
      city: 'Italia',
      url: 'http://localhost/rail-vp.pb',
      staticGtfsUrl: 'https://mock.test/rail-static.zip',
      defaultType: 'train' as const,
      classify: (raw: string) => ({
        type: 'train' as const,
        cleanRoute: raw,
        callsign: `Treno ${raw}`,
      }),
    },
    {
      id: 'venezia-actv',
      operator: 'ACTV',
      city: 'Venezia',
      url: 'http://localhost/actv-vp.pb',
      staticGtfsUrl: 'https://mock.test/actv-static.zip',
      defaultType: 'ship' as const,
      classify: (raw: string) => ({
        type: 'ship' as const,
        cleanRoute: raw,
        callsign: `Vaporetto ${raw}`,
      }),
    },
  ];
}

// Midday Rome timestamp on Saturday 2026-11-14 (12:00:00 CET) so midnight wrap never skews tests
const TEST_BASE_MS = Date.UTC(2026, 10, 14, 11, 0, 0);

function getInternalCaches(rs: RouteService) {
  return rs as unknown as {
    stopScheduleCache: Map<
      string,
      { createdAt: number; byTrip: Map<string, { sec: number; seq?: number }> }
    >;
    tripStopTimesCache: Map<
      string,
      Array<{ stopId: string; sequence: number; arrivalSec?: number }>
    >;
    tripUpdatesCache: Map<
      string,
      {
        byTripId: Map<string, any>;
        byVehicleId: Map<string, any>;
        byStopId: Map<string, any[]>;
        fetchedAt: number;
      }
    >;
  };
}

describe('Live Timing, Coincidence Recovery, Rail Sync & Complete Timetables', () => {
  it('detects early runs slipping away, catchable early runs, and rescues trips via live boarding delay', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(store, [createBaseFeeds()[0]], {
      maxStaticFeeds: 2,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        [
          'routes.txt',
          [
            'route_id,route_short_name,route_long_name,route_type',
            'R4,4,Drosso - Falchera,0',
            'R15,15,Corriero - Brissogne,0',
            'R68,68,Caffaro - Frejus,3',
          ].join('\n'),
        ],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S_A,101,PORTA NUOVA,45.0622,7.6782',
            'S_B,102,CASTELLO,45.0710,7.6860',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R4,W,T4_EARLY,FALCHERA,0',
            'R4,W,T4_NEXT,FALCHERA,0',
            'R15,W,T15_CATCHABLE_EARLY,BRISSOGNE,0',
            'R68,W,T68_RESCUED_LATE,FREJUS,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('torino-gtt', staticIdx);

    const dayInfo = getZonedDayInfo(staticIdx.agencyTimezone, TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    const caches = getInternalCaches(rs);

    caches.stopScheduleCache.set('torino-gtt:S_A', {
      createdAt: Date.now(),
      byTrip: new Map([
        // T4_EARLY scheduled +2 min from base, but runs -180s (-3m) early -> already passed!
        ['T4_EARLY', { sec: baseSec + 120, seq: 1 }],
        // T4_NEXT scheduled +10 min -> catches next run!
        ['T4_NEXT', { sec: baseSec + 600, seq: 1 }],
        // T15_CATCHABLE_EARLY scheduled +4 min, runs -90s (-1.5m early, live +2.5m -> catchable!)
        ['T15_CATCHABLE_EARLY', { sec: baseSec + 240, seq: 1 }],
        // T68_RESCUED_LATE scheduled -60s (would be missed statically), delayed +300s (+5m -> live +4m -> rescued!)
        ['T68_RESCUED_LATE', { sec: baseSec - 60, seq: 1 }],
      ]),
    });

    caches.stopScheduleCache.set('torino-gtt:S_B', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T4_EARLY', { sec: baseSec + 540, seq: 6 }],
        ['T4_NEXT', { sec: baseSec + 1020, seq: 6 }],
        ['T15_CATCHABLE_EARLY', { sec: baseSec + 660, seq: 6 }],
        ['T68_RESCUED_LATE', { sec: baseSec + 420, seq: 6 }],
      ]),
    });

    caches.tripUpdatesCache.set('torino-gtt', {
      fetchedAt: Date.now(),
      byVehicleId: new Map(),
      byStopId: new Map(),
      byTripId: new Map([
        ['T4_EARLY', { tripId: 'T4_EARLY', delaySec: -180, stopUpdates: [] }],
        ['T4_NEXT', { tripId: 'T4_NEXT', delaySec: 0, stopUpdates: [] }],
        ['T15_CATCHABLE_EARLY', { tripId: 'T15_CATCHABLE_EARLY', delaySec: -90, stopUpdates: [] }],
        ['T68_RESCUED_LATE', { tripId: 'T68_RESCUED_LATE', delaySec: 300, stopUpdates: [] }],
      ]),
    });

    const options = await rs.queryTransitItineraries(
      { lat: 45.0622, lon: 7.6782, label: 'Porta Nuova' },
      { lat: 45.0710, lon: 7.6860, label: 'Castello' },
      TEST_BASE_MS,
    );

    const opt4 = options.find((o) => o.legs.some((l) => l.line === '4'));
    expect(opt4).toBeDefined();
    expect(opt4!.coincidenceSummary?.status).toBe('missed');
    expect(opt4!.coincidenceSummary?.headline).toContain('anticipo');

    const opt15 = options.find((o) => o.legs.some((l) => l.line === '15'));
    expect(opt15).toBeDefined();
    expect(opt15!.legs.find((l) => l.line === '15')!.liveTimingStatus).toBe('early');

    const opt68 = options.find((o) => o.legs.some((l) => l.line === '68'));
    expect(opt68).toBeDefined();
    expect(opt68!.coincidenceSummary?.status).toBe('rescued');
    expect(opt68!.legs.find((l) => l.line === '68')!.liveNote).toContain('riesci a prenderlo');
  });

  it('flags lost transfer coincidences due to Leg 1 delay and automatically locks onto backup run + supports rescued transfers', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(store, [createBaseFeeds()[0]], {
      maxStaticFeeds: 2,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR4,4,Porta Nuova - Hub,0\nR68,68,Hub - Madonna del Pilone,3\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S_ORIG,201,PORTA NUOVA,45.0622,7.6782',
            'S_HUB,202,CORSO REGIO PARCO HUB,45.0740,7.6900',
            'S_DEST,203,MADONNA DEL PILONE,45.0780,7.7120',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R4,W,T4_MAIN,FALCHERA,0',
            'R68,W,T68_LOST,PILONE,0',
            'R68,W,T68_BACKUP,PILONE,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('torino-gtt', staticIdx);

    const dayInfo = getZonedDayInfo(staticIdx.agencyTimezone, TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    const caches = getInternalCaches(rs);

    caches.stopScheduleCache.set('torino-gtt:S_ORIG', {
      createdAt: Date.now(),
      byTrip: new Map([['T4_MAIN', { sec: baseSec + 120, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('torino-gtt:S_HUB', {
      createdAt: Date.now(),
      byTrip: new Map([
        // Leg 1 scheduled arrival +600s, RT delay +300s -> live arrival +900s!
        ['T4_MAIN', { sec: baseSec + 600, seq: 5 }],
        // First Bus 68 leaves at +780s (static margin +3m = 180s -> OK statically, but live margin -2m = -120s -> LOST!)
        ['T68_LOST', { sec: baseSec + 780, seq: 1 }],
        // Backup Bus 68 leaves at +1380s (live margin +8m = 480s -> recovered!)
        ['T68_BACKUP', { sec: baseSec + 1380, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('torino-gtt:S_DEST', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T68_LOST', { sec: baseSec + 1260, seq: 8 }],
        ['T68_BACKUP', { sec: baseSec + 1860, seq: 8 }],
      ]),
    });

    // Seed trip stop_times sequences for 1-transfer intermediate stop graph traversal
    caches.tripStopTimesCache.set('torino-gtt:T4_MAIN', [
      { stopId: 'S_ORIG', sequence: 1, arrivalSec: baseSec + 120 },
      { stopId: 'S_HUB', sequence: 5, arrivalSec: baseSec + 600 },
    ]);
    caches.tripStopTimesCache.set('torino-gtt:T68_LOST', [
      { stopId: 'S_HUB', sequence: 1, arrivalSec: baseSec + 780 },
      { stopId: 'S_DEST', sequence: 8, arrivalSec: baseSec + 1260 },
    ]);
    caches.tripStopTimesCache.set('torino-gtt:T68_BACKUP', [
      { stopId: 'S_HUB', sequence: 1, arrivalSec: baseSec + 1380 },
      { stopId: 'S_DEST', sequence: 8, arrivalSec: baseSec + 1860 },
    ]);

    caches.tripUpdatesCache.set('torino-gtt', {
      fetchedAt: Date.now(),
      byVehicleId: new Map(),
      byStopId: new Map(),
      byTripId: new Map([
        ['T4_MAIN', { tripId: 'T4_MAIN', delaySec: 300, stopUpdates: [] }],
        ['T68_LOST', { tripId: 'T68_LOST', delaySec: 0, stopUpdates: [] }],
        ['T68_BACKUP', { tripId: 'T68_BACKUP', delaySec: 0, stopUpdates: [] }],
      ]),
    });

    const options = await rs.queryTransitItineraries(
      { lat: 45.0622, lon: 7.6782, label: 'Porta Nuova' },
      { lat: 45.0780, lon: 7.7120, label: 'Madonna del Pilone' },
      TEST_BASE_MS,
    );

    const transferOpt = options.find(
      (o) =>
        o.legs.filter((l) => l.mode !== 'walk').length >= 2 &&
        o.legs.some((l) => l.line === '4') &&
        o.legs.some((l) => l.line === '68'),
    );
    expect(transferOpt).toBeDefined();
    expect(transferOpt!.coincidenceSummary?.status).toBe('missed');
    expect(transferOpt!.coincidenceSummary?.transfers.length).toBeGreaterThanOrEqual(1);
    const tr = transferOpt!.coincidenceSummary!.transfers[0];
    expect(tr.status).toBe('missed');
    expect(tr.scheduledMarginSec).toBe(150);
    expect(tr.liveMarginSec).toBeGreaterThanOrEqual(400);
    expect(tr.missedConnectionTimeMs).toBeDefined();
    expect(tr.recoveredDepartureMs).toBeGreaterThan(tr.missedConnectionTimeMs!);

    // Scenario B: Rescued transfer (static margin was -90s impossible, Leg 2 delayed +300s opens +210s live margin!)
    caches.stopScheduleCache.set('torino-gtt:S_HUB', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T4_MAIN', { sec: baseSec + 600, seq: 5 }],
        ['T68_LOST', { sec: baseSec + 540, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('torino-gtt:S_DEST', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T68_LOST', { sec: baseSec + 1020, seq: 8 }],
      ]),
    });
    caches.tripStopTimesCache.set('torino-gtt:T68_LOST', [
      { stopId: 'S_HUB', sequence: 1, arrivalSec: baseSec + 540 },
      { stopId: 'S_DEST', sequence: 8, arrivalSec: baseSec + 1020 },
    ]);
    caches.tripUpdatesCache.set('torino-gtt', {
      fetchedAt: Date.now(),
      byVehicleId: new Map(),
      byStopId: new Map(),
      byTripId: new Map([
        ['T4_MAIN', { tripId: 'T4_MAIN', delaySec: 0, stopUpdates: [] }],
        ['T68_LOST', { tripId: 'T68_LOST', delaySec: 300, stopUpdates: [] }],
      ]),
    });

    const rescuedOptions = await rs.queryTransitItineraries(
      { lat: 45.0622, lon: 7.6782, label: 'Porta Nuova' },
      { lat: 45.0780, lon: 7.7120, label: 'Madonna del Pilone' },
      TEST_BASE_MS,
    );
    const rescuedTransferOpt = rescuedOptions.find(
      (o) =>
        o.coincidenceSummary?.status === 'rescued' &&
        o.coincidenceSummary.transfers.some((t) => t.status === 'rescued'),
    );
    expect(rescuedTransferOpt).toBeDefined();
    expect(rescuedTransferOpt!.coincidenceSummary!.transfers[0].liveMarginSec).toBe(210);
  });

  it('synchronizes 2-transfer Urban -> Rail (Viaggiatreno live) -> Urban corridors and supports arriveByMs', async () => {
    const store = new InMemorySpatialStore(60_000);
    const feeds = createBaseFeeds();

    const mockViaggiatreno: Partial<ViaggiatrenoService> = {
      getStationTrainHints: async (stationName: string) => {
        const map = new Map<string, ViaggiatrenoTrainHint>();
        if (stationName.toUpperCase().includes('PORTA NUOVA')) {
          map.set('2001', {
            trainNumber: '2001',
            category: 'RV',
            destination: 'MILANO CENTRALE',
            platform: '1',
            cancelled: true,
            delayMin: 0,
            delaySec: 0,
            scheduledTimeMs: TEST_BASE_MS + 900_000,
            realTimeMs: TEST_BASE_MS + 900_000,
          });
          map.set('2005', {
            trainNumber: '2005',
            category: 'RV',
            destination: 'MILANO CENTRALE',
            platform: '4',
            cancelled: false,
            delayMin: 6,
            delaySec: 360,
            scheduledTimeMs: TEST_BASE_MS + 1200_000,
            realTimeMs: TEST_BASE_MS + 1560_000,
          });
        }
        return map;
      },
    };

    const rs = new RouteService(store, [feeds[0], feeds[1]], {
      maxStaticFeeds: 4,
      routeGeometry: new RouteGeometryService({ enabled: false }),
      viaggiatreno: mockViaggiatreno as ViaggiatrenoService,
    });

    const gttIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR4,4,Sud - Porta Nuova,0\nR10,10,Station B - Quartiere Nord,3\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'GTT_ORIG,301,VIA NIZZA SUD,45.0500,7.6730',
            'GTT_PN,302,STAZIONE PORTA NUOVA,45.0623,7.6784',
            'GTT_CHIV,303,PIAZZA STAZIONE B,45.1885,7.8878',
            'GTT_DEST,304,QUARTIERE NORD,45.1990,7.8960',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R4,W,TGTT_1,PORTA NUOVA,0',
            'R10,W,TGTT_2,QUARTIERE NORD,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('torino-gtt', gttIdx);

    const railIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nTR1,RV 2001,Torino - Milano,2\nTR2,RV 2005,Torino - Milano,2\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'FS_TO,ITTO,TORINO PORTA NUOVA FS,45.0620,7.6785',
            'FS_CHIV,ITCH,STAZIONE B FS,45.1882,7.8880',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'TR1,W,TRAIL_CANCELLED,MILANO CENTRALE,0',
            'TR2,W,TRAIL_LIVE,MILANO CENTRALE,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('italia-trenitalia', railIdx);

    const dayInfo = getZonedDayInfo(gttIdx.agencyTimezone, TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    const caches = getInternalCaches(rs);

    caches.stopScheduleCache.set('torino-gtt:GTT_ORIG', {
      createdAt: Date.now(),
      byTrip: new Map([['TGTT_1', { sec: baseSec + 120, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('torino-gtt:GTT_PN', {
      createdAt: Date.now(),
      byTrip: new Map([['TGTT_1', { sec: baseSec + 480, seq: 4 }]]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:FS_TO', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['TRAIL_CANCELLED', { sec: baseSec + 900, seq: 1 }],
        ['TRAIL_LIVE', { sec: baseSec + 1200, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:FS_CHIV', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['TRAIL_CANCELLED', { sec: baseSec + 1800, seq: 2 }],
        ['TRAIL_LIVE', { sec: baseSec + 2100, seq: 2 }],
      ]),
    });
    caches.stopScheduleCache.set('torino-gtt:GTT_CHIV', {
      createdAt: Date.now(),
      byTrip: new Map([['TGTT_2', { sec: baseSec + 2820, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('torino-gtt:GTT_DEST', {
      createdAt: Date.now(),
      byTrip: new Map([['TGTT_2', { sec: baseSec + 3240, seq: 5 }]]),
    });

    caches.tripStopTimesCache.set('torino-gtt:TGTT_1', [
      { stopId: 'GTT_ORIG', sequence: 1, arrivalSec: baseSec + 120 },
      { stopId: 'GTT_PN', sequence: 4, arrivalSec: baseSec + 480 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:TRAIL_CANCELLED', [
      { stopId: 'FS_TO', sequence: 1, arrivalSec: baseSec + 900 },
      { stopId: 'FS_CHIV', sequence: 2, arrivalSec: baseSec + 1800 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:TRAIL_LIVE', [
      { stopId: 'FS_TO', sequence: 1, arrivalSec: baseSec + 1200 },
      { stopId: 'FS_CHIV', sequence: 2, arrivalSec: baseSec + 2100 },
    ]);
    caches.tripStopTimesCache.set('torino-gtt:TGTT_2', [
      { stopId: 'GTT_CHIV', sequence: 1, arrivalSec: baseSec + 2820 },
      { stopId: 'GTT_DEST', sequence: 5, arrivalSec: baseSec + 3240 },
    ]);

    const corridorOptions = await rs.queryTransitItineraries(
      { lat: 45.0500, lon: 7.6730, label: 'Via Nizza Sud' },
      { lat: 45.1990, lon: 7.8960, label: 'Quartiere Nord' },
      TEST_BASE_MS,
    );

    const railBridgeOpt = corridorOptions.find(
      (o) =>
        o.legs.some((l) => l.line === '4') &&
        o.legs.some((l) => l.vehicleType === 'train') &&
        o.legs.some((l) => l.line === '10'),
    );
    expect(railBridgeOpt).toBeDefined();
    const trainLeg = railBridgeOpt!.legs.find((l) => l.vehicleType === 'train')!;
    // Cancelled RV 2001 must be filtered out; live RV 2005 with Bin. 4 & +6 min delay must be selected!
    expect(trainLeg.line).toBe('RV 2005');
    expect(trainLeg.platformLabel).toBe('Bin. 4');
    expect(trainLeg.delaySec).toBe(360);
    expect(railBridgeOpt!.coincidenceSummary?.transfers.length).toBeGreaterThanOrEqual(2);
  });

  it('provides all-mode line directories and full bidirectional GTFS timetables with RT overlays', async () => {
    const store = new InMemorySpatialStore(60_000);
    store.upsert({
      id: 'venezia-actv:VAP1',
      type: 'ship',
      callsign: 'Vaporetto 1',
      lat: 45.437,
      lon: 12.332,
      altitude: 0,
      speed: 6,
      heading: 90,
      updatedAt: Date.now(),
      meta: {
        operator: 'ACTV',
        city: 'Venezia',
        routeId: '1',
        rawRouteId: '1',
        tripId: 'TV_1',
        source: 'venezia-actv',
      },
    });

    const feeds = createBaseFeeds();
    feeds[2] = { ...feeds[2], tripUpdatesUrl: 'https://mock.test/actv-tu.pb' } as any;
    const rs = new RouteService(store, feeds, {
      maxStaticFeeds: 4,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });

    const actvIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n1,1,P.le Roma - Lido,4\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'V1,V1,Piazzale Roma,45.4380,12.3180',
            'V2,V2,Rialto,45.4379,12.3358',
            'V3,V3,Lido SME,45.4170,12.3690',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            '1,W,TV_1,Lido SME,0',
            '1,W,TV_2,Piazzale Roma,1',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('venezia-actv', actvIdx);

    const internal = getInternalCaches(rs);
    const dayInfo = getZonedDayInfo(actvIdx.agencyTimezone, TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    internal.tripStopTimesCache.set('venezia-actv:TV_1', [
      { stopId: 'V1', sequence: 1, arrivalSec: baseSec + 300 },
      { stopId: 'V2', sequence: 2, arrivalSec: baseSec + 900 },
      { stopId: 'V3', sequence: 3, arrivalSec: baseSec + 1800 },
    ]);
    internal.tripStopTimesCache.set('venezia-actv:TV_2', [
      { stopId: 'V3', sequence: 1, arrivalSec: baseSec + 600 },
      { stopId: 'V2', sequence: 2, arrivalSec: baseSec + 1500 },
      { stopId: 'V1', sequence: 3, arrivalSec: baseSec + 2100 },
    ]);
    internal.tripUpdatesCache.set('venezia-actv', {
      fetchedAt: Date.now(),
      byVehicleId: new Map(),
      byStopId: new Map(),
      byTripId: new Map([
        ['TV_1', { tripId: 'TV_1', delaySec: 180, stopUpdates: [] }],
      ]),
    });

    const lines = await rs.getLinesInBounds(
      { minLat: 45.3, maxLat: 45.6, minLon: 12.1, maxLon: 12.5 },
      20,
    );
    expect(lines.some((l) => l.feedId === 'venezia-actv' && l.line === '1' && l.vehicleType === 'ship')).toBe(true);

    const timetable = await rs.getLineTimetable('venezia-actv', '1', { nowMs: TEST_BASE_MS });
    expect(timetable).not.toBeNull();
    expect(timetable!.vehicleType).toBe('ship');
    expect(timetable!.directions.length).toBe(2);
    expect(timetable!.directions[0].stops.length).toBe(3);
    expect(timetable!.directions[0].trips.length).toBeGreaterThanOrEqual(1);
    const liveTrip = timetable!.directions.flatMap((d) => d.trips).find((t) => t.tripId === 'TV_1');
    expect(liveTrip).toBeDefined();
    expect(liveTrip!.isLive).toBe(true);
    expect(liveTrip!.delaySec).toBe(180);
  });

  it('accurately counts 5+ min door-to-door walks to/from stops and bridges synthetic scheduled trips', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(store, [createBaseFeeds()[0]], {
      maxStaticFeeds: 2,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });

    const gttIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR15,15,Corsa Sintetica,0\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            // ~340m straight line north of origin (~420m street / ~6 min walk)
            'ST_A,401,FERMATA PARTENZA,45.0650,7.6780',
            // ~300m straight line south of dest (~370m street / ~5 min walk)
            'ST_B,402,FERMATA ARRIVO,45.0750,7.6880',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R15,W,SYNTH_UNREACHABLE,BRISSOGNE,0',
            'R15,W,SYNTH_VALID,BRISSOGNE,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('torino-gtt', gttIdx);

    const dayInfo = getZonedDayInfo(gttIdx.agencyTimezone, TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);

    rs.registerScheduledStopProvider('torino-gtt', (stopId) => {
      if (stopId === 'ST_A') {
        return [
          // Leaves in 3.5 min — UNREACHABLE because walk takes ~6 min!
          {
            tripId: 'SYNTH_UNREACHABLE',
            vehicleType: 'tram',
            line: '15',
            destination: 'BRISSOGNE',
            stopId: 'ST_A',
            scheduledTimeMs: TEST_BASE_MS + 210_000,
            realTimeMs: TEST_BASE_MS + 210_000,
            isLive: true,
          },
          // Leaves in 10 min — REACHABLE after ~6 min walk!
          {
            tripId: 'SYNTH_VALID',
            vehicleType: 'tram',
            line: '15',
            destination: 'BRISSOGNE',
            stopId: 'ST_A',
            scheduledTimeMs: TEST_BASE_MS + 600_000,
            realTimeMs: TEST_BASE_MS + 600_000,
            isLive: true,
          },
        ];
      }
      if (stopId === 'ST_B') {
        return [
          {
            tripId: 'SYNTH_UNREACHABLE',
            vehicleType: 'tram',
            line: '15',
            destination: 'BRISSOGNE',
            stopId: 'ST_B',
            scheduledTimeMs: TEST_BASE_MS + 690_000,
            realTimeMs: TEST_BASE_MS + 690_000,
            isLive: true,
          },
          {
            tripId: 'SYNTH_VALID',
            vehicleType: 'tram',
            line: '15',
            destination: 'BRISSOGNE',
            stopId: 'ST_B',
            scheduledTimeMs: TEST_BASE_MS + 1080_000,
            realTimeMs: TEST_BASE_MS + 1080_000,
            isLive: true,
          },
        ];
      }
      return [];
    });

    rs.registerScheduledTripProvider('torino-gtt', (tripId) => {
      if (tripId === 'SYNTH_VALID') {
        return [
          { stopId: 'ST_A', sequence: 1, arrivalSec: baseSec + 600 },
          { stopId: 'ST_B', sequence: 2, arrivalSec: baseSec + 1080 },
        ];
      }
      return null;
    });

    const opts = await rs.queryTransitItineraries(
      { lat: 45.0620, lon: 7.6780, label: 'Casa Mia' },
      { lat: 45.0777, lon: 7.6880, label: 'Ufficio' },
      TEST_BASE_MS,
    );

    expect(opts.length).toBeGreaterThanOrEqual(1);
    const opt = opts[0];
    // Must pick SYNTH_VALID (10:00 ride) rather than impossible SYNTH_UNREACHABLE (3.5 min)
    expect(opt.legs[0].mode).toBe('walk');
    expect(opt.legs[1].mode).toBe('transit');
    expect(opt.legs[2].mode).toBe('walk');
    expect(opt.legs[0].durationSec).toBeGreaterThanOrEqual(300); // ~6 min walk counted!
    expect(opt.legs[2].durationSec).toBeGreaterThanOrEqual(240); // ~5 min final walk counted!
    // Door-to-door total duration must equal walk1 + tram(8m) + walk2, NOT just tram(8m)!
    expect(opt.departureMs).toBe(TEST_BASE_MS + 600_000 - opt.legs[0].durationSec * 1000);
    expect(opt.arrivalMs).toBe(TEST_BASE_MS + 1080_000 + opt.legs[2].durationSec * 1000);
    expect(opt.totalDurationSec).toBe(Math.round((opt.arrivalMs - opt.departureMs) / 1000));
    expect(opt.totalDurationSec).toBeGreaterThanOrEqual(1020);
  });

  it('deduplicates coupled/split same-platform rail trips & identical bus replacements, and splits terminus arrivals vs departures', async () => {
    const store = new InMemorySpatialStore(60_000);
    const railFeed = createBaseFeeds()[1];
    const mockViaggiatreno = {
      getStationTrainHints: async () =>
        new Map<string, ViaggiatrenoTrainHint>([
          [
            '2011',
            {
              trainNumber: '2011',
              category: 'RV',
              platform: '3',
              origin: 'SAVONA',
              destination: 'TORINO PORTA NUOVA',
              board: 'arrival',
            },
          ],
          [
            '9540',
            {
              trainNumber: '9540',
              category: 'FR',
              platform: '8',
              origin: 'TORINO PORTA NUOVA',
              destination: 'ROMA TERMINI',
              board: 'departure',
            },
          ],
        ]),
    } as unknown as ViaggiatrenoService;

    const rs = new RouteService(store, [railFeed], {
      maxStaticFeeds: 2,
      viaggiatreno: mockViaggiatreno,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });

    const idx = buildCompactGtfsIndex(
      new Map<string, string>([
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station,platform_code',
            'S00219,TORINO PORTA NUOVA,45.0619,7.6786,1,,',
            'S00219:platform:5,TORINO PORTA NUOVA,45.0619,7.6786,0,S00219,5',
          ].join('\n'),
        ],
        [
          'routes.txt',
          [
            'route_id,route_short_name,route_long_name,route_type',
            'R_REG_A,REG,Torino - Cuneo,2',
            'R_REG_B,REG,Torino - Limone,2',
            'R_BUS_1,BUS,Torino - Fossano,2',
            'R_RV,RV,Savona - Torino,2',
            'R_FR,FR,Torino - Roma,2',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R_REG_A,SVC1,T_CUNEO,CUNEO,0',
            'R_REG_B,SVC1,T_LIMONE,LIMONE,0',
            'R_BUS_1,SVC1,T_BUS_1,FOSSANO,0',
            'R_BUS_1,SVC1,T_BUS_2,FOSSANO,0',
            'R_RV,SVC1,T_RV_2011,TORINO PORTA NUOVA,1',
            'R_FR,SVC1,T_FR_9540,ROMA TERMINI,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('italia-trenitalia', idx);

    const nowSec = Math.round((Date.now() - getZonedDayInfo(undefined, Date.now()).midnightEpochMs) / 1000) + 1200;
    const caches = getInternalCaches(rs);
    caches.stopScheduleCache.set('italia-trenitalia:S00219', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T_BUS_1', { sec: nowSec + 420, seq: 1 }],
        ['T_BUS_2', { sec: nowSec + 420, seq: 1 }],
        ['T_RV_2011', { sec: nowSec + 120, seq: 12 }],
        ['T_FR_9540', { sec: nowSec + 600, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:S00219:platform:5', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T_CUNEO', { sec: nowSec + 900, seq: 1 }],
        ['T_LIMONE', { sec: nowSec + 900, seq: 1 }],
      ]),
    });

    const board = await rs.getStopArrivals('S00219', {
      feedId: 'italia-trenitalia',
      lat: 45.0619,
      lon: 7.6786,
      name: 'TORINO PORTA NUOVA',
      includeSiblings: true,
    });

    // Duplicate BUS (11:32 FOSSANO x2) -> collapsed into 1 row
    const busRows = board.arrivals.filter((a) => a.line === 'BUS' && a.destination === 'FOSSANO');
    expect(busRows.length).toBe(1);

    // Coupled/split REG on Bin. 5 (CUNEO + LIMONE at same minute & track) -> collapsed into 1 row
    const regRows = board.arrivals.filter((a) => a.line === 'REG' && a.platformLabel === 'Bin. 5');
    expect(regRows.length).toBe(1);
    expect(regRows[0].destination).toBe('CUNEO / LIMONE');

    // Terminating RV 2011 at TORINO PORTA NUOVA -> arrival with origin 'SAVONA'
    const rvArrival = board.arrivals.find((a) => a.tripId === 'T_RV_2011');
    expect(rvArrival?.movement).toBe('arrival');
    expect(rvArrival?.origin).toBe('SAVONA');

    // Departing FR 9540 -> departure toward ROMA TERMINI
    const frDep = board.arrivals.find((a) => a.tripId === 'T_FR_9540');
    expect(frDep?.movement).toBe('departure');
    expect(frDep?.destination).toBe('ROMA TERMINI');
  });

  it('deduplicates cross-feed train hubs and twin bus poles in searchStops while keeping distinct transit modes', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(
      store,
      [
        {
          id: 'italia-trenitalia',
          operator: 'Trenitalia',
          city: 'Rete Nazionale',
          url: 'http://localhost/ti.pb',
          staticGtfsUrl: 'http://localhost/ti.zip',
          defaultType: 'train',
        },
        {
          id: 'fr-sncf',
          operator: 'SNCF',
          city: 'Francia',
          url: 'http://localhost/sncf.pb',
          staticGtfsUrl: 'http://localhost/sncf.zip',
          defaultType: 'train',
        },
        {
          id: 'torino-metro',
          operator: 'GTT',
          city: 'Torino',
          url: 'http://localhost/metro.pb',
          staticGtfsUrl: 'http://localhost/metro.zip',
          defaultType: 'metro',
        },
        {
          id: 'torino-gtt',
          operator: 'GTT',
          city: 'Torino',
          url: 'http://localhost/gtt.pb',
          staticGtfsUrl: 'http://localhost/gtt.zip',
          defaultType: 'bus',
        },
      ],
      {
        maxStaticFeeds: 4,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    rs.seedStaticIndex(
      'italia-trenitalia',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_RV,RV,Torino - Milano,2\n'],
          ['stops.txt', 'stop_id,stop_code,stop_name,stop_lat,stop_lon\nIT_PN,,TORINO PORTA NUOVA,45.0620,7.6780\n'],
          ['trips.txt', 'trip_id,route_id,service_id,trip_headsign,direction_id\nT_TI,R_RV,W,MILANO CENTRALE,0\n'],
        ]),
      ),
    );
    rs.seedStaticIndex(
      'fr-sncf',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_TGV,TGV,Torino - Paris,2\n'],
          ['stops.txt', 'stop_id,stop_code,stop_name,stop_lat,stop_lon\nFR_PN,,TORINO PORTA NUOVA,45.0622,7.6782\n'],
          ['trips.txt', 'trip_id,route_id,service_id,trip_headsign,direction_id\nT_FR,R_TGV,W,PARIS LYON,0\n'],
        ]),
      ),
    );
    rs.seedStaticIndex(
      'torino-metro',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_M1,M1,Fermi - Bengasi,1\n'],
          ['stops.txt', 'stop_id,stop_code,stop_name,stop_lat,stop_lon\nM_PN,8224,METRO PORTA NUOVA,45.0624,7.6784\n'],
          ['trips.txt', 'trip_id,route_id,service_id,trip_headsign,direction_id\nT_M1,R_M1,W,BENGASI,0\n'],
        ]),
      ),
    );
    rs.seedStaticIndex(
      'torino-gtt',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_68,68,Frejus - Cafasso,3\n'],
          [
            'stops.txt',
            [
              'stop_id,stop_code,stop_name,stop_lat,stop_lon',
              'GTT_252,252,Fermata 252 - PORTA NUOVA,45.0619,7.6778',
              'GTT_253,253,Fermata 253 - PORTA NUOVA,45.0621,7.6779',
              'GTT_39,39,Fermata 39 - PORTA NUOVA,45.0625,7.6783',
            ].join('\n'),
          ],
          ['trips.txt', 'trip_id,route_id,service_id,trip_headsign,direction_id\nT_68,R_68,W,CAFFARO,0\n'],
        ]),
      ),
    );

    const results = await rs.searchStops('Torino Porta Nuova', 45.062, 7.678, 8);
    const trainResults = results.filter((s) => s.feedId === 'italia-trenitalia' || s.feedId === 'fr-sncf');
    expect(trainResults).toHaveLength(1);
    expect(trainResults[0].feedId).toBe('italia-trenitalia');

    const metroResults = results.filter((s) => s.feedId === 'torino-metro');
    expect(metroResults).toHaveLength(1);
    expect(metroResults[0].stopName).toBe('METRO PORTA NUOVA');

    const gttResults = results.filter((s) => s.feedId === 'torino-gtt');
    expect(gttResults).toHaveLength(1);
    expect(gttResults[0].twinCount).toBe(3);
  });

  it('splits multi-corridor rail timetables cleanly with contextual stop filtering and resolves passed trip status', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(
      store,
      [
        {
          id: 'italia-trenitalia',
          operator: 'Trenitalia',
          city: 'Rete Nazionale',
          url: 'http://localhost/ti.pb',
          staticGtfsUrl: 'http://localhost/ti.zip',
          defaultType: 'train',
        },
      ],
      {
        maxStaticFeeds: 2,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_RV,RV,Regionale Veloce,2\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'TPN,,TORINO PORTA NUOVA,45.0620,7.6780',
            'VENT,,VENTIMIGLIA,43.7910,7.6080',
            'VRPN,,VERONA PORTA NUOVA,45.4290,10.9820',
            'VESL,,VENEZIA S.LUCIA,45.4410,12.3210',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R_RV,W,T_TPN_VENT,VENTIMIGLIA,0',
            'R_RV,W,T_VR_VE,VENEZIA S.LUCIA,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('italia-trenitalia', staticIdx);

    const nowMs = Date.now();
    const dayInfo = getZonedDayInfo(staticIdx.agencyTimezone, nowMs);
    const nowSec = Math.round((nowMs - dayInfo.midnightEpochMs) / 1000);

    rs.registerScheduledTripProvider('italia-trenitalia', (tripId) => {
      if (tripId === 'T_TPN_VENT') {
        return [
          { stopId: 'TPN', sequence: 1, arrivalSec: nowSec - 7200 },
          { stopId: 'VENT', sequence: 2, arrivalSec: nowSec - 3600 },
        ];
      }
      if (tripId === 'T_VR_VE') {
        return [
          { stopId: 'VRPN', sequence: 1, arrivalSec: nowSec + 1800 },
          { stopId: 'VESL', sequence: 2, arrivalSec: nowSec + 5400 },
        ];
      }
      return null;
    });

    const caches = getInternalCaches(rs);
    caches.tripUpdatesCache.set('italia-trenitalia', {
      fetchedAt: Date.now(),
      byVehicleId: new Map(),
      byStopId: new Map(),
      byTripId: new Map([
        ['T_TPN_VENT', { tripId: 'T_TPN_VENT', delaySec: 420, stopUpdates: [] }],
      ]),
    });

    // Without stop filter: both distinct corridors remain separate instead of merged into one misleading Ventimiglia bucket
    const fullTt = await rs.getLineTimetable('italia-trenitalia', 'RV', { nowMs });
    expect(fullTt).not.toBeNull();
    expect(fullTt!.directions.length).toBe(2);
    const tpnBranch = fullTt!.directions.find((d) =>
      d.trips.some((t) => t.tripId === 'T_TPN_VENT'),
    );
    const vrBranch = fullTt!.directions.find((d) =>
      d.trips.some((t) => t.tripId === 'T_VR_VE'),
    );
    expect(tpnBranch?.trips[0].originName).toBe('TORINO PORTA NUOVA');
    expect(vrBranch?.trips[0].originName).toBe('VERONA PORTA NUOVA');

    // Contextual stop filter for Torino Porta Nuova excludes Verona -> Venezia corridor
    const tpnTt = await rs.getLineTimetable('italia-trenitalia', 'RV', {
      nowMs,
      stopId: 'TPN',
      stopName: 'TORINO PORTA NUOVA',
      lat: 45.062,
      lon: 7.678,
    });
    expect(tpnTt?.directions).toHaveLength(1);
    expect(tpnTt?.filterStopName).toBe('TORINO PORTA NUOVA');
    expect(tpnTt?.directions[0].trips[0].tripId).toBe('T_TPN_VENT');

    // Clicking a passed/completed train opens full status + delay even with zero live GPS dot
    const status = await rs.getTripStatus('italia-trenitalia', 'T_TPN_VENT', { isPassed: true });
    expect(status).not.toBeNull();
    expect(status!.vehicle.meta?.tripStatus).toBe('completed');
    expect(status!.route.delaySec).toBe(420);
    expect(status!.route.previousStops).toHaveLength(2);
    expect(status!.route.upcomingStops).toHaveLength(0);
    expect(status!.route.previousStops?.every((s) => s.isPassed)).toBe(true);
  });

  it('keeps 1-minute and <6-minute transfers at major rail hubs and flags them with an at_risk banner', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(store, [createBaseFeeds()[1]], {
      maxStaticFeeds: 2,
      routeGeometry: new RouteGeometryService({ enabled: false }),
    });

    const railIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR1,REG 101,Asti - Torino,2\nR2,RV 202,Torino - Milano,2\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'ASTI,ASTI,ASTI,44.8990,8.2070',
            'TPN,TPN,TORINO PORTA NUOVA,45.0622,7.6782',
            'MIL,MIL,MILANO CENTRALE,45.4860,9.2040',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R1,W,T_IN,TORINO PORTA NUOVA,0',
            'R2,W,T_OUT_1M,MILANO CENTRALE,0',
            'R2,W,T_OUT_4M,MILANO CENTRALE,0',
          ].join('\n'),
        ],
      ]),
    );
    rs.seedStaticIndex('italia-trenitalia', railIdx);

    const dayInfo = getZonedDayInfo(railIdx.agencyTimezone, TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    const caches = getInternalCaches(rs);

    caches.stopScheduleCache.set('italia-trenitalia:ASTI', {
      createdAt: Date.now(),
      byTrip: new Map([['T_IN', { sec: baseSec + 300, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:TPN', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T_IN', { sec: baseSec + 1800, seq: 2 }],
        ['T_OUT_1M', { sec: baseSec + 1860, seq: 1 }], // 1 min (60s) transfer at major hub!
        ['T_OUT_4M', { sec: baseSec + 2040, seq: 1 }], // 4 min (240s) transfer at major hub!
      ]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:MIL', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['T_OUT_1M', { sec: baseSec + 5400, seq: 2 }],
        ['T_OUT_4M', { sec: baseSec + 5580, seq: 2 }],
      ]),
    });

    caches.tripStopTimesCache.set('italia-trenitalia:T_IN', [
      { stopId: 'ASTI', sequence: 1, arrivalSec: baseSec + 300 },
      { stopId: 'TPN', sequence: 2, arrivalSec: baseSec + 1800 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:T_OUT_1M', [
      { stopId: 'TPN', sequence: 1, arrivalSec: baseSec + 1860 },
      { stopId: 'MIL', sequence: 2, arrivalSec: baseSec + 5400 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:T_OUT_4M', [
      { stopId: 'TPN', sequence: 1, arrivalSec: baseSec + 2040 },
      { stopId: 'MIL', sequence: 2, arrivalSec: baseSec + 5580 },
    ]);

    const options = await rs.queryTransitItineraries(
      { lat: 44.8990, lon: 8.2070, label: 'Asti' },
      { lat: 45.4860, lon: 9.2040, label: 'Milano Centrale' },
      TEST_BASE_MS,
    );

    const opt1m = options.find((o) => o.coincidenceSummary?.headline?.includes('(1 min)'));
    const opt4m = options.find((o) => o.coincidenceSummary?.headline?.includes('(4 min)'));
    expect(opt1m).toBeDefined();
    expect(opt4m).toBeDefined();
    expect(opt1m!.coincidenceSummary?.status).toBe('at_risk');
    expect(opt4m!.coincidenceSummary?.status).toBe('at_risk');
  });

  it('deduplicates cross-feed trains with 1-3 min scheduled skew and prefers the real delayed entry', () => {
    const schedA = TEST_BASE_MS + 25 * 60_000; // 12:25
    const schedB = TEST_BASE_MS + 23 * 60_000; // 12:23 (2 min skew)
    const realB = schedB + 40 * 60_000; // 13:03 (+40m delay)

    const deduped = deduplicateStationArrivals(
      [
        {
          source: 'fr-sncf',
          stopId: 'StopArea:OCE83000356',
          tripId: 'OCESN9244F1187_F:OUI:FR:Line::87686006:83016451:7:1353:20261212',
          vehicleId: 'sncf:1',
          line: 'TGV',
          destination: 'MILANO PORTA GARIBALDI',
          movement: 'departure',
          scheduledTimeMs: schedA,
          realTimeMs: schedA,
          isLive: true,
          vehicleType: 'train',
        },
        {
          source: 'italia-trenitalia',
          stopId: '00222',
          tripId: 'vt:9244',
          line: 'TGV 9244',
          destination: 'MILANO PORTA GARIBALDI',
          movement: 'departure',
          scheduledTimeMs: schedB,
          realTimeMs: realB,
          delaySec: 2400,
          isLive: true,
          confirmedPlatform: 'Bin. 2',
          platformLabel: 'Bin. 2',
          vehicleType: 'train',
        },
      ],
      true,
    );

    expect(deduped).toHaveLength(1);
    expect(deduped[0].delaySec).toBe(2400);
    expect(deduped[0].realTimeMs).toBe(realB);
    expect(deduped[0].line).toBe('TGV 9244');
  });

  it('keeps direct high-speed trains omitted from partial Viaggiatreno boards and prunes Pareto-dominated feeder transfers', async () => {
    const store = new InMemorySpatialStore(60_000);
    const hints = new Map<string, ViaggiatrenoTrainHint>();
    for (let i = 0; i < 10; i++) {
      hints.set(`${3000 + i}`, { trainNumber: `${3000 + i}`, category: 'REG', delaySec: 0 });
    }
    const partialViaggiatreno = {
      async getStationTrainHints() {
        return hints;
      },
    } as unknown as ViaggiatrenoService;

    const rs = new RouteService(
      store,
      [
        {
          id: 'italia-italo',
          operator: 'Italo',
          city: 'Italia',
          url: 'http://localhost/italo-vp.pb',
          staticGtfsUrl: 'https://mock.test/italo-static.zip',
          fixedCleanRoute: 'Italo',
          defaultType: 'train',
        },
        {
          id: 'to-gtt',
          operator: 'GTT',
          city: 'Torino',
          url: 'http://localhost/gtt-vp.pb',
          staticGtfsUrl: 'https://mock.test/gtt-static.zip',
          defaultType: 'bus',
        },
      ],
      {
        maxStaticFeeds: 4,
        allowViaggiatreno: true,
        routeGeometry: new RouteGeometryService({ enabled: false }),
        viaggiatreno: partialViaggiatreno,
      },
    );

    rs.seedStaticIndex(
      'italia-italo',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nIT,Italo,Torino - Milano,2\n'],
          [
            'stops.txt',
            [
              'stop_id,stop_name,stop_lat,stop_lon',
              'TPN,Torino Porta Nuova (Turin),45.0623,7.6783',
              'TPS,Torino Porta Susa,45.0724,7.6656',
              'MIL,Milano Centrale (Milan),45.4859,9.2043',
            ].join('\n'),
          ],
          [
            'trips.txt',
            [
              'route_id,service_id,trip_id,trip_headsign,direction_id',
              'IT,W,IT_9939,Milano Centrale,0',
            ].join('\n'),
          ],
        ]),
      ),
    );
    rs.seedStaticIndex(
      'to-gtt',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nM1,M1,Porta Nuova - Porta Susa,1\n'],
          [
            'stops.txt',
            [
              'stop_id,stop_name,stop_lat,stop_lon',
              'GTT_PN,METRO PORTA NUOVA,45.0625,7.6785',
              'GTT_PS,METRO PORTA SUSA,45.0725,7.6658',
            ].join('\n'),
          ],
          [
            'trips.txt',
            [
              'route_id,service_id,trip_id,trip_headsign,direction_id',
              'M1,W,M1_1,Fermi,0',
            ].join('\n'),
          ],
        ]),
      ),
    );

    const dayInfo = getZonedDayInfo('Europe/Rome', TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    const caches = getInternalCaches(rs);

    caches.stopScheduleCache.set('italia-italo:TPN', {
      createdAt: Date.now(),
      byTrip: new Map([['IT_9939', { sec: baseSec + 900, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('italia-italo:TPS', {
      createdAt: Date.now(),
      byTrip: new Map([['IT_9939', { sec: baseSec + 1380, seq: 2 }]]),
    });
    caches.stopScheduleCache.set('italia-italo:MIL', {
      createdAt: Date.now(),
      byTrip: new Map([['IT_9939', { sec: baseSec + 5400, seq: 3 }]]),
    });
    caches.tripStopTimesCache.set('italia-italo:IT_9939', [
      { stopId: 'TPN', sequence: 1, arrivalSec: baseSec + 900 },
      { stopId: 'TPS', sequence: 2, arrivalSec: baseSec + 1380 },
      { stopId: 'MIL', sequence: 3, arrivalSec: baseSec + 5400 },
    ]);

    caches.stopScheduleCache.set('to-gtt:GTT_PN', {
      createdAt: Date.now(),
      byTrip: new Map([['M1_1', { sec: baseSec + 240, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('to-gtt:GTT_PS', {
      createdAt: Date.now(),
      byTrip: new Map([['M1_1', { sec: baseSec + 600, seq: 2 }]]),
    });
    caches.tripStopTimesCache.set('to-gtt:M1_1', [
      { stopId: 'GTT_PN', sequence: 1, arrivalSec: baseSec + 240 },
      { stopId: 'GTT_PS', sequence: 2, arrivalSec: baseSec + 600 },
    ]);

    const options = await rs.queryTransitItineraries(
      { lat: 45.0623, lon: 7.6783, name: 'TORINO PORTA NUOVA' },
      { lat: 45.4859, lon: 9.2043, name: 'MILANO CENTRALE' },
      TEST_BASE_MS,
    );

    expect(options.length).toBeGreaterThanOrEqual(1);
    expect(options[0].transfers).toBe(0);
    expect(options[0].legs.some((l) => l.mode === 'transit' && l.line?.includes('Italo'))).toBe(true);
    // Dominated M1 Porta Nuova -> Porta Susa -> Italo 9939 transfer must be pruned
    expect(options.some((o) => o.transfers > 0)).toBe(false);
  });

  it('ignores compound Italo NTV-XXXX-YYYY transfer trips and locks named rail endpoints to the requested station', async () => {
    const store = new InMemorySpatialStore(60_000);
    const rs = new RouteService(
      store,
      [
        {
          id: 'italia-italo',
          operator: 'Italo',
          city: 'Italia',
          url: 'http://localhost/italo-vp.pb',
          staticGtfsUrl: 'https://mock.test/italo-static.zip',
          fixedCleanRoute: 'Italo',
          defaultType: 'train',
        },
        {
          id: 'italia-trenitalia',
          operator: 'Trenitalia',
          city: 'Italia',
          url: 'http://localhost/ti-vp.pb',
          staticGtfsUrl: 'https://mock.test/ti-static.zip',
          defaultType: 'train',
        },
      ],
      {
        maxStaticFeeds: 4,
        allowViaggiatreno: false,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    rs.seedStaticIndex(
      'italia-italo',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nIT,Italo,Torino - Venezia,2\n'],
          [
            'stops.txt',
            [
              'stop_id,stop_name,stop_lat,stop_lon',
              'TOP,Torino Porta Nuova (Turin),45.0623,7.6783',
              'MC_,Milano Centrale (Milan),45.4859,9.2043',
              'VSL,Venezia S.Lucia (Venice),45.4411,12.3210',
            ].join('\n'),
          ],
          [
            'trips.txt',
            [
              'route_id,service_id,trip_id,trip_headsign,direction_id',
              'IT,W,NTV-9955-8995,Venezia S.Lucia (Venice),0',
              'IT,W,NTV-9955-3b80ecad,Napoli Centrale,0',
              'IT,W,NTV-8995,Venezia S.Lucia (Venice),0',
            ].join('\n'),
          ],
        ]),
      ),
    );
    rs.seedStaticIndex(
      'italia-trenitalia',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_FR,FR,Torino - Milano,2\n'],
          [
            'stops.txt',
            [
              'stop_id,stop_name,stop_lat,stop_lon',
              'TPN,TORINO PORTA NUOVA,45.0623,7.6783',
              'MIC,MILANO CENTRALE,45.4859,9.2043',
              'MPG,MILANO PORTA GARIBALDI,45.4848,9.1879',
            ].join('\n'),
          ],
          [
            'trips.txt',
            [
              'route_id,service_id,trip_id,trip_headsign,direction_id',
              'R_FR,W,FR_9321,MILANO PORTA GARIBALDI,0',
            ].join('\n'),
          ],
        ]),
      ),
    );

    const dayInfo = getZonedDayInfo('Europe/Rome', TEST_BASE_MS);
    const baseSec = Math.round((TEST_BASE_MS - dayInfo.midnightEpochMs) / 1000);
    const caches = getInternalCaches(rs);

    caches.stopScheduleCache.set('italia-italo:TOP', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['NTV-9955-8995', { sec: baseSec + 600, seq: 1 }],
        ['NTV-9955-3b80ecad', { sec: baseSec + 600, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('italia-italo:MC_', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['NTV-9955-8995', { sec: baseSec + 4200, seq: 2 }],
        ['NTV-9955-3b80ecad', { sec: baseSec + 4200, seq: 2 }],
        ['NTV-8995', { sec: baseSec + 8100, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('italia-italo:VSL', {
      createdAt: Date.now(),
      byTrip: new Map([
        ['NTV-9955-8995', { sec: baseSec + 16980, seq: 3 }],
        ['NTV-8995', { sec: baseSec + 16980, seq: 2 }],
      ]),
    });
    caches.tripStopTimesCache.set('italia-italo:NTV-9955-8995', [
      { stopId: 'TOP', sequence: 1, arrivalSec: baseSec + 600 },
      { stopId: 'MC_', sequence: 2, arrivalSec: baseSec + 4200 },
      { stopId: 'VSL', sequence: 3, arrivalSec: baseSec + 16980 },
    ]);
    caches.tripStopTimesCache.set('italia-italo:NTV-9955-3b80ecad', [
      { stopId: 'TOP', sequence: 1, arrivalSec: baseSec + 600 },
      { stopId: 'MC_', sequence: 2, arrivalSec: baseSec + 4200 },
    ]);
    caches.tripStopTimesCache.set('italia-italo:NTV-8995', [
      { stopId: 'MC_', sequence: 1, arrivalSec: baseSec + 8100 },
      { stopId: 'VSL', sequence: 2, arrivalSec: baseSec + 16980 },
    ]);

    caches.stopScheduleCache.set('italia-trenitalia:TPN', {
      createdAt: Date.now(),
      byTrip: new Map([['FR_9321', { sec: baseSec + 600, seq: 1 }]]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:MPG', {
      createdAt: Date.now(),
      byTrip: new Map([['FR_9321', { sec: baseSec + 4500, seq: 2 }]]),
    });
    caches.tripStopTimesCache.set('italia-trenitalia:FR_9321', [
      { stopId: 'TPN', sequence: 1, arrivalSec: baseSec + 600 },
      { stopId: 'MPG', sequence: 2, arrivalSec: baseSec + 4500 },
    ]);

    // 1) Torino PN -> Venezia S.Lucia must build 1-transfer NTV-9955 -> NTV-8995 (not fake 0T NTV-9955-8995)
    const toVeOptions = await rs.queryTransitItineraries(
      { lat: 45.0623, lon: 7.6783, name: 'TORINO PORTA NUOVA' },
      { lat: 45.4411, lon: 12.3210, name: 'VENEZIA S.LUCIA' },
      TEST_BASE_MS,
    );
    expect(toVeOptions.length).toBeGreaterThanOrEqual(1);
    expect(toVeOptions.some((o) => o.transfers === 0)).toBe(false);
    expect(toVeOptions[0].transfers).toBe(1);
    expect(toVeOptions[0].legs.filter((l) => l.mode === 'transit')).toHaveLength(2);

    // 2) Torino PN -> Milano Centrale must NOT include FR_9321 terminating at Milano Porta Garibaldi
    const toMiCentrale = await rs.queryTransitItineraries(
      { lat: 45.0623, lon: 7.6783, name: 'TORINO PORTA NUOVA' },
      { lat: 45.4859, lon: 9.2043, name: 'MILANO CENTRALE' },
      TEST_BASE_MS,
    );
    expect(toMiCentrale.some((o) => o.legs.some((l) => l.tripId === 'FR_9321'))).toBe(false);
    expect(toMiCentrale.some((o) => o.legs.some((l) => l.toName === 'MILANO PORTA GARIBALDI'))).toBe(false);
  });
});
