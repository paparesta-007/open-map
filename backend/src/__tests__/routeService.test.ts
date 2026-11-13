import { describe, expect, it } from 'vitest';
import { DEFAULT_TRANSIT_FEEDS } from '../config/transitFeeds.js';
import { FlightEnrichmentService } from '../services/flightEnrichmentService.js';
import { RouteGeometryService } from '../services/routeGeometryService.js';
import { RouteService } from '../services/routeService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import { buildCompactGtfsIndex } from '../utils/gtfsParser.js';

describe('RouteService & TransitFeed Classifiers', () => {
  it('classifies Torino GTT trams, metro, and buses accurately', () => {
    const gtt = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'torino-gtt')!;
    expect(gtt.classify!('4U', '6012')).toEqual({
      type: 'tram',
      cleanRoute: '4',
      callsign: 'Tram 4 · 6012',
    });
    expect(gtt.classify!('METROU', '101')).toEqual({
      type: 'metro',
      cleanRoute: 'M1',
      callsign: 'Metro M1 · 101',
    });
    expect(gtt.classify!('68U', '3310')).toEqual({
      type: 'bus',
      cleanRoute: '68',
      callsign: 'Linea 68',
    });
  });

  it('classifies Roma ATAC trams, metro, and buses accurately', () => {
    const roma = DEFAULT_TRANSIT_FEEDS.find((f) => f.id === 'roma-atac')!;
    expect(roma.classify!('8', '9201').type).toBe('tram');
    expect(roma.classify!('MEA', '12').type).toBe('metro');
    expect(roma.classify!('2BUS', '405').type).toBe('bus');
  });

  it('resolves full route shape, final destination, and next stop from seeded GTFS index', async () => {
    const store = new InMemorySpatialStore(60_000);
    store.upsert({
      id: 'torino-gtt:6046U',
      type: 'tram',
      callsign: 'Tram 4 · 6046',
      lat: 45.063,
      lon: 7.679,
      altitude: 0,
      speed: 8,
      heading: 15,
      updatedAt: Date.now(),
      meta: {
        operator: 'GTT Torino',
        city: 'Torino',
        routeId: '4',
        rawRouteId: '4U',
        tripId: 'T100',
        stopId: 'S2',
        source: 'torino-gtt',
      },
    });

    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT Torino',
          city: 'Torino',
          url: 'http://localhost/vp.pb',
          staticGtfsUrl: 'http://localhost/gtfs.zip',
          defaultType: 'bus',
        },
      ],
      {
        maxStaticFeeds: 2,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name\n4U,4,Drosso - Falchera\n'],
        [
          'stops.txt',
          'stop_id,stop_name,stop_lat,stop_lon\nS1,Drosso,45.015,7.632\nS2,Porta Nuova,45.0625,7.6788\nS3,Falchera,45.125,7.705\n',
        ],
        [
          'trips.txt',
          'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n4U,W,T100,FALCHERA,0,SH_4\n',
        ],
        [
          'shapes.txt',
          'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH_4,45.015,7.632,1\nSH_4,45.0625,7.6788,2\nSH_4,45.125,7.705,3\n',
        ],
      ]),
    );

    routeService.seedStaticIndex('torino-gtt', staticIdx);

    const details = await routeService.getVehicleRoute('torino-gtt:6046U');
    expect(details).not.toBeNull();
    expect(details!.source).toBe('gtfs');
    expect(details!.destination).toBe('FALCHERA');
    expect(details!.routeLongName).toBe('Drosso - Falchera');
    expect(details!.nextStop?.name).toBe('Porta Nuova');
    expect(details!.shape).toHaveLength(3);

    // Verify bounded LRU eviction when seeding > maxStaticFeeds (2)
    routeService.seedStaticIndex('feed-2', staticIdx);
    routeService.seedStaticIndex('feed-3', staticIdx);
    expect(routeService.getCacheSizes().staticFeeds).toBe(2);
  });

  it('builds trail and projected trajectory for aircraft', async () => {
    const store = new InMemorySpatialStore(60_000);
    store.upsert({
      id: 'air:4ca123',
      type: 'aircraft',
      callsign: 'RYR412',
      lat: 45.1,
      lon: 7.6,
      altitude: 10_500,
      speed: 230,
      heading: 90,
      updatedAt: Date.now(),
    });

    const routeService = new RouteService(store, [], {
      flightEnrichment: new FlightEnrichmentService({ enabled: false }),
    });
    const details = await routeService.getVehicleRoute('air:4ca123');
    expect(details).not.toBeNull();
    expect(details!.source).toBe('trail');
    expect(details!.projectedPath?.length).toBe(3);
  });

  it('resolves sibling twin stops and line shapes for transit stops', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT Torino',
          city: 'Torino',
          url: 'http://localhost/vp.pb',
          staticGtfsUrl: 'http://localhost/gtfs.zip',
          defaultType: 'bus',
        },
      ],
      {
        maxStaticFeeds: 2,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name\n15U,15,Sassi - Braccini\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S100,100,Porta Nuova,45.0625,7.6788',
            'S101,101,Porta Nuova,45.0627,7.6790',
          ].join('\n'),
        ],
        [
          'trips.txt',
          'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\n15U,W,T15,BRACCINI,0,SH_15\n',
        ],
        [
          'shapes.txt',
          'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH_15,45.0625,7.6788,1\nSH_15,45.0650,7.6810,2\n',
        ],
      ]),
    );

    routeService.seedStaticIndex('torino-gtt', staticIdx);

    const pins = await routeService.getStopsInBounds({
      minLat: 45.06,
      maxLat: 45.07,
      minLon: 7.67,
      maxLon: 7.69,
    });
    expect(pins.length).toBe(2);
    expect(pins[0].twinCount).toBe(2);

    const arrivals = await routeService.getStopArrivals('S100', { feedId: 'torino-gtt' });
    expect(arrivals.stopName).toBe('Porta Nuova');
    expect(arrivals.siblingStops).toHaveLength(1);
    expect(arrivals.siblingStops[0].stopId).toBe('S101');

    const shape = await routeService.getLineShape('torino-gtt', '15');
    expect(shape).toHaveLength(2);
  });

  it('returns station lineShapes, filtered servingVehicleIds, and backfilled ETA/RTA on getStopArrivals', async () => {
    const store = new InMemorySpatialStore(60_000);
    const now = Date.now();
    store.upsert({
      id: 'trenitalia:RV2025',
      type: 'train',
      lat: 45.05,
      lon: 7.68,
      altitude: 0,
      speed: 25,
      heading: 0,
      callsign: 'RV 2025',
      timestamp: now,
      meta: {
        operator: 'Trenitalia',
        city: 'Torino',
        routeId: 'RV',
        rawRouteId: 'RV',
        tripId: 'TR_CUNEO',
        stopId: 'S100',
        source: 'trenitalia',
      },
    });
    store.upsert({
      id: 'trenitalia:RV3030',
      type: 'train',
      lat: 44.65,
      lon: 8.12,
      altitude: 0,
      speed: 28,
      heading: 165,
      callsign: 'RV 3030',
      timestamp: now,
      meta: {
        operator: 'Trenitalia',
        city: 'Torino',
        routeId: 'RV',
        rawRouteId: 'RV',
        tripId: 'TR_SAVONA',
        stopId: 'S100',
        source: 'trenitalia',
      },
    });
    store.upsert({
      id: 'trenitalia:FR9999',
      type: 'train',
      lat: 45.06,
      lon: 7.68,
      altitude: 0,
      speed: 35,
      heading: 90,
      callsign: 'FR 9999',
      timestamp: now,
      meta: {
        operator: 'Trenitalia',
        city: 'Torino',
        routeId: 'FR',
        rawRouteId: 'FR',
        tripId: 'TR_FR',
        stopId: 'S999',
        source: 'trenitalia',
      },
    });

    const routeService = new RouteService(
      store,
      [
        {
          id: 'trenitalia',
          operator: 'Trenitalia',
          city: 'Italia',
          url: 'http://localhost/vp.pb',
          staticGtfsUrl: 'http://localhost/gtfs.zip',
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
        ['routes.txt', 'route_id,route_short_name,route_long_name\nRV,RV,Torino - Cuneo / Savona\nFR,FR,Torino - Milano\n'],
        ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nS100,Carmagnola,44.847,7.717\nS999,Torino Porta Susa,45.072,7.665\n'],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id',
            'RV,W,TR_CUNEO,CUNEO,0,SH_CUNEO',
            'RV,W,TR_SAVONA,SAVONA,0,SH_SAVONA',
          ].join('\n'),
        ],
        [
          'shapes.txt',
          [
            'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence',
            'SH_CUNEO,44.847,7.717,1',
            'SH_CUNEO,44.384,7.541,2',
            'SH_SAVONA,44.847,7.717,1',
            'SH_SAVONA,44.309,8.481,2',
          ].join('\n'),
        ],
      ]),
    );
    routeService.seedStaticIndex('trenitalia', staticIdx);

    const stationPins = await routeService.getStopsInBounds(
      { minLat: 44.5, maxLat: 45.2, minLon: 7.2, maxLon: 8.1 },
      200,
      { onlyTrainStations: true },
    );
    expect(stationPins.map((s) => s.stopId)).toContain('S100');

    const arrivals = await routeService.getStopArrivals('S100', { feedId: 'trenitalia' });
    expect(arrivals.servingVehicleIds).toContain('trenitalia:RV2025');
    expect(arrivals.servingVehicleIds).toContain('trenitalia:RV3030');
    expect(arrivals.servingVehicleIds).not.toContain('trenitalia:FR9999');
    const rvBranches = arrivals.lineShapes?.filter((s) => s.line === 'RV') ?? [];
    expect(rvBranches.length).toBeGreaterThanOrEqual(2);
    expect(rvBranches.some((s) => s.headsign === 'CUNEO' && s.shape.length === 2)).toBe(true);
    expect(rvBranches.some((s) => s.headsign === 'SAVONA' && s.shape.length === 2)).toBe(true);
    for (const item of arrivals.arrivals) {
      if (item.realTimeMs != null) {
        expect(item.scheduledTimeMs).toBeTypeOf('number');
      }
      if (item.scheduledTimeMs != null) {
        expect(item.realTimeMs).toBeTypeOf('number');
      }
    }
  });

  it('matches multi-token city+stop searches like "torino xvii" and merges scheduled metro stop arrivals', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT Torino',
          city: 'Torino',
          url: 'http://localhost/vp.pb',
          staticGtfsUrl: 'http://localhost/gtfs.zip',
          defaultType: 'bus',
        },
      ],
      {
        maxStaticFeeds: 4,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name\nMETRO,M1,Fermi - Bengasi\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S18,8212,METRO XVIII DICEMBRE,45.0715,7.6695',
            'S99,100,PORTA NUOVA,45.0625,7.6788',
          ].join('\n'),
        ],
      ]),
    );
    routeService.seedStaticIndex('torino-gtt', staticIdx);

    const searchRes = await routeService.searchStops('torino xvii');
    expect(searchRes.length).toBeGreaterThanOrEqual(1);
    expect(searchRes[0].stopName).toBe('METRO XVIII DICEMBRE');

    const now = Date.now();
    routeService.registerScheduledStopProvider('torino-gtt', () => [
      {
        tripId: 'M1_T1',
        vehicleId: 'torino-metro:M1_T1',
        vehicleType: 'metro',
        line: 'M1',
        destination: 'BENGASI',
        stopId: 'S18',
        scheduledTimeMs: now + 180_000,
        realTimeMs: now + 180_000,
        delaySec: 0,
        isLive: true,
        isPassed: false,
      },
    ]);

    const board = await routeService.getStopArrivals('S18', { feedId: 'torino-gtt' });
    expect(board.arrivals).toHaveLength(1);
    expect(board.arrivals[0].line).toBe('M1');
    expect(board.arrivals[0].destination).toBe('BENGASI');
  });

  it('binds train station POI clicks over closer bus stops using name and preferType hints', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT',
          city: 'Torino',
          url: 'http://localhost/gtt.pb',
          staticGtfsUrl: 'http://localhost/gtt.zip',
          defaultType: 'bus',
        },
        {
          id: 'italia-trenitalia',
          operator: 'Trenitalia',
          city: 'Rete Nazionale',
          url: 'http://localhost/fs.pb',
          staticGtfsUrl: 'http://localhost/fs.zip',
          defaultType: 'train',
        },
      ],
      {
        maxStaticFeeds: 4,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    routeService.seedStaticIndex(
      'torino-gtt',
      buildCompactGtfsIndex(
        new Map([
          ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nBUS_1,C.SO VITTORIO,45.0628,7.6776\n'],
        ]),
      ),
    );
    routeService.seedStaticIndex(
      'italia-trenitalia',
      buildCompactGtfsIndex(
        new Map([
          ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nFS_PN,TORINO PORTA NUOVA,45.0616,7.6790\n'],
        ]),
      ),
    );

    // Clicked base-map railway POI near the outer plaza (35m from bus stop, ~175m from rail center)
    const matched = await routeService.findNearbyStop(45.0629, 7.6778, 700, {
      name: 'Torino Porta Nuova',
      preferType: 'train',
    });
    expect(matched).not.toBeNull();
    expect(matched?.feedId).toBe('italia-trenitalia');
    expect(matched?.stopId).toBe('FS_PN');
  });
});
