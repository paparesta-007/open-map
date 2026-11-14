import { describe, expect, it } from 'vitest';
import { RouteGeometryService } from '../services/routeGeometryService.js';
import { RouteService } from '../services/routeService.js';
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
});
