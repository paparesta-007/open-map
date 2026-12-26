import { describe, expect, it, vi } from 'vitest';
import { buildFeedClassifier, DEFAULT_TRANSIT_FEEDS, loadAllFeedDefinitions } from '../config/transitFeeds.js';
import { FlightEnrichmentService } from '../services/flightEnrichmentService.js';
import { RouteGeometryService } from '../services/routeGeometryService.js';
import {
  estimateStationEndpointAccess,
  estimateTransferPlatformAccess,
  RouteService,
} from '../services/routeService.js';
import type { ViaggiatrenoService, ViaggiatrenoTrainHint } from '../services/viaggiatrenoService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import { buildCompactGtfsIndex, getActiveServiceIdsForDate } from '../utils/gtfsParser.js';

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
    const romaDef = loadAllFeedDefinitions({ includeDisabled: true }).find((f) => f.id === 'roma-atac')!;
    const romaClassify = buildFeedClassifier(romaDef);
    expect(romaClassify('8', '9201').type).toBe('tram');
    expect(romaClassify('MEA', '12').type).toBe('metro');
    expect(romaClassify('2BUS', '405').type).toBe('bus');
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

  it('deduplicates station wrappers, platform sub-stops, and cross-feed rail stops while resolving station routes', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'italia-trenitalia',
          operator: 'Trenitalia',
          city: 'Rete Nazionale',
          url: 'http://localhost/fs.pb',
          staticGtfsUrl: 'http://localhost/fs.zip',
          defaultType: 'train',
        },
        {
          id: 'italia-italo',
          operator: 'Italo AV',
          city: 'Alta Velocita',
          url: 'http://localhost/italo.pb',
          staticGtfsUrl: 'http://localhost/italo.zip',
          defaultType: 'train',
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

    const fsIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR1,RV,Torino - Milano,2\n'],
        [
          'stops.txt',
          'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\n' +
            '00219,TORINO PORTA NUOVA,45.0616,7.6790,0,00219:station\n' +
            '00219:station,TORINO PORTA NUOVA,45.0616,7.6790,1,\n' +
            '00219:platform:1,TORINO PORTA NUOVA Bin. 1,45.0615,7.6789,0,00219:station\n',
        ],
        [
          'trips.txt',
          'trip_id,route_id,service_id,trip_headsign,shape_id,direction_id\nFS_T1,R1,S1,Milano Centrale,SH1,0\n',
        ],
        [
          'shapes.txt',
          'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH1,45.0616,7.6790,1\nSH1,45.4860,9.2040,2\n',
        ],
      ]),
    );
    expect(fsIdx.stops.get('00219:station')?.locationType).toBe(1);
    expect(fsIdx.stops.get('00219')?.parentStation).toBe('00219:station');

    routeService.seedStaticIndex('italia-trenitalia', fsIdx);
    routeService.seedStaticIndex(
      'italia-italo',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nI1,AV,Italo AV,2\n'],
          ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station\nTPN,Torino Porta Nuova,45.0617,7.6791,0,TPN:station\nTPN:station,Torino Porta Nuova,45.0617,7.6791,1,\n'],
        ]),
      ),
    );
    routeService.seedStaticIndex(
      'torino-gtt',
      buildCompactGtfsIndex(
        new Map([
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n101U,M1,Metro M1,1\n68,68,Linea 68,3\n'],
          [
            'stops.txt',
            'stop_id,stop_name,stop_lat,stop_lon\nM_PN,METRO PORTA NUOVA,45.0620,7.6785\nBUS_PN,PORTA NUOVA,45.0621,7.6786\n',
          ],
        ]),
      ),
    );
    routeService.registerStopTypeOverrides('torino-gtt', new Map([['M_PN', 'metro']]));

    const pins = await routeService.getStopsInBounds({
      minLat: 45.055,
      maxLat: 45.07,
      minLon: 7.67,
      maxLon: 7.69,
    });

    const trainPins = pins.filter((p) => p.vehicleType === 'train');
    expect(trainPins).toHaveLength(1);
    expect(trainPins[0].feedId).toBe('italia-trenitalia');
    expect(trainPins[0].stopId).toBe('00219');

    const metroPins = pins.filter((p) => p.vehicleType === 'metro');
    expect(metroPins.map((p) => p.stopId)).toContain('M_PN');

    const now = Date.now();
    store.upsert({
      id: 'italia-trenitalia:train1',
      type: 'train',
      callsign: 'RV 2015',
      lat: 45.0616,
      lon: 7.679,
      altitude: 0,
      speed: 0,
      heading: 45,
      updatedAt: now,
      meta: {
        source: 'italia-trenitalia',
        routeId: 'RV',
        rawRouteId: 'R1',
        tripId: 'FS_T1',
        stopId: '00219',
      },
    });
    store.upsert({
      id: 'italia-italo:9912',
      type: 'train',
      callsign: 'Italo 9912',
      lat: 45.0617,
      lon: 7.6791,
      altitude: 0,
      speed: 0,
      heading: 90,
      updatedAt: now,
      meta: {
        source: 'italia-italo',
        routeId: 'AV',
        stopId: 'TPN',
      },
    });
    store.upsert({
      id: 'torino-gtt:68',
      type: 'bus',
      callsign: 'Linea 68',
      lat: 45.0621,
      lon: 7.6786,
      altitude: 0,
      speed: 5,
      heading: 0,
      updatedAt: now,
      meta: {
        source: 'torino-gtt',
        routeId: '68',
        stopId: 'BUS_PN',
      },
    });

    // Even if caller clicks :station directly, base stopId + cross-feed Italo should resolve while excluding urban bus
    const board = await routeService.getStopArrivals('00219:station', {
      feedId: 'italia-trenitalia',
      lat: 45.0616,
      lon: 7.679,
      name: 'TORINO PORTA NUOVA',
      includeSiblings: true,
    });
    expect(board.servingVehicleIds).toContain('italia-trenitalia:train1');
    expect(board.servingVehicleIds).toContain('italia-italo:9912');
    expect(board.servingVehicleIds).not.toContain('torino-gtt:68');
    expect(board.lineShapes.length).toBeGreaterThanOrEqual(1);

    const fsArrival = board.arrivals.find((a) => a.vehicleId === 'italia-trenitalia:train1');
    const italoArrival = board.arrivals.find((a) => a.vehicleId === 'italia-italo:9912');
    expect(fsArrival?.operator).toBe('Trenitalia');
    expect(fsArrival?.source).toBe('italia-trenitalia');
    expect(italoArrival?.operator).toBe('Italo AV');
    expect(italoArrival?.source).toBe('italia-italo');
  });

  it('isolates surface tram/bus stops from nearby metro stations and deduplicates twin metro pins', async () => {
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
          coverageBbox: { minLat: 44.95, maxLat: 45.18, minLon: 7.55, maxLon: 7.78 },
        },
      ],
      { maxStaticFeeds: 2, routeGeometry: new RouteGeometryService({ enabled: false }) },
    );

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n10U,10,Line 10,0\nM1U,M1,Fermi - Bengasi,1\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            '1975,28,Fermata 28 - XVIII DICEMBRE,45.07210,7.66950',
            '3630,8212,METRO XVIII DICEMBRE,45.07145,7.66960',
            '3631,8213,METRO XVIII DICEMBRE,45.07195,7.66995',
          ].join('\n'),
        ],
      ]),
    );
    staticIdx.metroStopIds = new Set(['3630', '3631']);
    routeService.seedStaticIndex('torino-gtt', staticIdx);

    const now = Date.now();
    routeService.registerScheduledStopProvider('torino-gtt', (sid) => {
      if (sid === '3630' || sid === '3631') {
        return [
          {
            tripId: 'M1_TRIP',
            vehicleType: 'metro',
            line: 'M1',
            destination: 'BENGASI',
            stopId: sid,
            scheduledTimeMs: now + 120_000,
            realTimeMs: now + 120_000,
            isLive: false,
            isPassed: false,
          },
        ];
      }
      return [];
    });

    // Twin metro pins ~62m apart must collapse into 1 metro pin
    const pins = await routeService.getStopsInBounds({
      minLat: 45.069,
      maxLat: 45.075,
      minLon: 7.666,
      maxLon: 7.674,
    });
    const metroPins = pins.filter((p) => p.vehicleType === 'metro');
    expect(metroPins).toHaveLength(1);

    // Clicking surface stop 1975 must NEVER pull M1 metro departures from 3630 (~73m away)
    const surfaceBoard = await routeService.getStopArrivals('1975', {
      feedId: 'torino-gtt',
      includeSiblings: true,
    });
    expect(surfaceBoard.arrivals.some((a) => a.line === 'M1')).toBe(false);
    expect(surfaceBoard.siblingStops.some((s) => s.stopId === '3630')).toBe(false);
  });

  it('filters active service_ids from calendar.txt and calendar_dates.txt exceptions', () => {
    const idx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_timezone\nGTT,GTT,Europe/Rome\n'],
        [
          'calendar.txt',
          [
            'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date',
            'WKDAY,1,1,1,1,1,0,0,20260101,20261231',
            'SAT,0,0,0,0,0,1,0,20260101,20261231',
          ].join('\n'),
        ],
        [
          'calendar_dates.txt',
          [
            'service_id,date,exception_type',
            'SAT,20261114,2',
            'SPEC_SAT,20261114,1',
          ].join('\n'),
        ],
      ]),
    );

    const active = getActiveServiceIdsForDate(idx, '20261114', 5)!; // Saturday (idx=5)
    expect(active.has('WKDAY')).toBe(false);
    expect(active.has('SAT')).toBe(false); // removed by exception_type=2
    expect(active.has('SPEC_SAT')).toBe(true); // added by exception_type=1
  });

  it('matches accented train stations (Ciriè/cirie) and never shows #code Dir. fallback on train platforms', async () => {
    const store = new InMemorySpatialStore(60_000);
    store.upsert({
      id: 'trenitalia-rfi:26114',
      type: 'train',
      callsign: 'SFM 26114',
      lat: 45.233,
      lon: 7.601,
      altitude: 0,
      speed: 14,
      heading: 5,
      updatedAt: Date.now(),
      meta: {
        operator: 'Trenitalia',
        city: 'Piemonte',
        routeId: 'REG',
        tripId: 'T_26114',
        stopId: 'S_CIRIE_B',
        source: 'trenitalia-rfi',
      },
    });
    store.upsert({
      id: 'trenitalia-rfi:26118',
      type: 'train',
      callsign: 'REG 26118',
      lat: 45.225,
      lon: 7.605,
      altitude: 0,
      speed: 18,
      heading: 0,
      updatedAt: Date.now(),
      meta: {
        operator: 'Trenitalia',
        city: 'Piemonte',
        routeId: 'REG',
        tripId: 'T_26118',
        stopId: 'S_CIRIE_A',
        source: 'trenitalia-rfi',
      },
    });

    const stubViaggiatreno = {
      async getStationTrainHints(stationName: string) {
        const map = new Map<string, ViaggiatrenoTrainHint>();
        if (stationName.toLowerCase().includes('ciri')) {
          map.set('26114', {
            trainNumber: '26114',
            category: 'SFM',
            platform: '4',
          });
        }
        return map;
      },
    } as unknown as ViaggiatrenoService;

    const routeService = new RouteService(
      store,
      [
        {
          id: 'trenitalia-rfi',
          operator: 'Trenitalia',
          city: 'Italia',
          url: 'http://localhost/rfi.pb',
          staticGtfsUrl: 'http://localhost/rfi.zip',
          tripUpdatesUrl: 'http://localhost/rfi-tu.pb',
          defaultType: 'train',
        },
      ],
      {
        maxStaticFeeds: 2,
        routeGeometry: new RouteGeometryService({ enabled: false }),
        viaggiatreno: stubViaggiatreno,
      },
    );

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_SFM,REG,Torino - Ciriè,2\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S_CIRIE_A,00601,Ciriè,45.2336,7.6012',
            'S_CIRIE_B,00601,Ciriè,45.2338,7.6014',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R_SFM,W,T_26114,GERMAGNANO,0',
            'R_SFM,W,T_26118,SAVONA,0',
          ].join('\n'),
        ],
      ]),
    );
    (routeService as unknown as { staticCache: Map<string, unknown> }).staticCache.set(
      'trenitalia-rfi',
      staticIdx,
    );

    const byPlain = await routeService.searchStops('cirie');
    const byAccent = await routeService.searchStops('Ciriè');
    expect(byPlain.some((s) => s.stopName === 'Ciriè')).toBe(true);
    expect(byAccent.some((s) => s.stopName === 'Ciriè')).toBe(true);

    const board = await routeService.getStopArrivals('S_CIRIE_A', {
      feedId: 'trenitalia-rfi',
      includeSiblings: true,
    });
    const matched26114 = board.arrivals.find((a) => a.tripId === 'T_26114');
    const matched26118 = board.arrivals.find((a) => a.tripId === 'T_26118');
    expect(matched26114?.platformLabel).toBe('Bin. 4');
    expect(matched26114?.line).toBe('SFM 26114');
    expect(matched26118?.platformLabel).toBeUndefined();
  });

  it('snaps train station lineShapes onto real railway geometry quickly and aligns stale fallback stop times to PC clock', async () => {
    const store = new InMemorySpatialStore(60_000);
    const now = Date.now();
    store.upsert({
      id: 'torino-gtt:8033',
      type: 'tram',
      callsign: 'Tram 9 · 8033',
      lat: 45.059,
      lon: 7.678,
      altitude: 0,
      speed: 7,
      heading: 340,
      updatedAt: now,
      meta: {
        operator: 'GTT Torino',
        city: 'Torino',
        routeId: '9',
        rawRouteId: '9U',
        tripId: 'LIVE_UNKNOWN_TRIP',
        source: 'torino-gtt',
      },
    });

    const routeGeom = new RouteGeometryService({ enabled: true, fetchFn: (async () => ({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            geometry: {
              coordinates: [
                [7.678, 45.062],
                [7.645, 45.145],
                [7.601, 45.233],
              ],
            },
          },
        ],
      }),
    })) as unknown as typeof fetch });

    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT Torino',
          city: 'Torino',
          url: 'http://localhost/gtt.pb',
          staticGtfsUrl: 'https://mock.test/gtt.zip',
          defaultType: 'bus',
        },
        {
          id: 'trenitalia-rfi',
          operator: 'Trenitalia',
          city: 'Italia',
          url: 'http://localhost/rfi.pb',
          staticGtfsUrl: 'http://localhost/rfi.zip',
          tripUpdatesUrl: 'http://localhost/rfi-tu.pb',
          defaultType: 'train',
        },
      ],
      {
        maxStaticFeeds: 4,
        routeGeometry: routeGeom,
      },
    );

    const gttIdx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_timezone\nGTT,GTT,Europe/Rome\n'],
        ['routes.txt', 'route_id,route_short_name,route_long_name\n9U,9,Tram 9\n'],
        [
          'stops.txt',
          'stop_id,stop_name,stop_lat,stop_lon\nS1,D Azeglio Cap,45.051,7.682\nS2,Valentino,45.059,7.678\nS3,Porta Nuova,45.062,7.678\n',
        ],
        [
          'trips.txt',
          'route_id,service_id,trip_id,trip_headsign,direction_id\n9U,W,FALLBACK_0600,STAMPALIA,0\n',
        ],
      ]),
    );

    const railIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_SFM,SFM4,Torino - Ciriè,2\n'],
        [
          'stops.txt',
          'stop_id,stop_name,stop_lat,stop_lon\nPN,Torino Porta Nuova,45.062,7.678\nCIR,Ciriè,45.233,7.601\n',
        ],
        [
          'trips.txt',
          'route_id,service_id,trip_id,trip_headsign,direction_id\nR_SFM,W,TR_401,CIRIE,0\n',
        ],
      ]),
    );

    const caches = routeService as unknown as {
      staticCache: Map<string, unknown>;
      tripUpdatesCache: Map<string, unknown>;
      tripStopTimesCache: Map<string, Array<{ stopId: string; sequence: number; arrivalSec?: number }>>;
    };
    caches.staticCache.set('torino-gtt', gttIdx);
    caches.staticCache.set('trenitalia-rfi', railIdx);
    caches.tripStopTimesCache.set('torino-gtt:LIVE_UNKNOWN_TRIP', [
      { stopId: 'S1', sequence: 1, arrivalSec: 6 * 3600 },
      { stopId: 'S2', sequence: 2, arrivalSec: 6 * 3600 + 180 },
      { stopId: 'S3', sequence: 3, arrivalSec: 6 * 3600 + 360 },
    ]);
    caches.tripUpdatesCache.set('trenitalia-rfi', {
      fetchedAt: now,
      byTripId: new Map([
        [
          'TR_401',
          {
            tripId: 'TR_401',
            routeId: 'R_SFM',
            stopUpdates: [
              { stopId: 'PN', sequence: 1, arrivalTimeMs: now + 120_000 },
              { stopId: 'CIR', sequence: 2, arrivalTimeMs: now + 900_000 },
            ],
          },
        ],
      ]),
      byVehicleId: new Map(),
      byStopId: new Map([
        [
          'PN',
          [
            {
              entry: {
                tripId: 'TR_401',
                routeId: 'R_SFM',
                stopUpdates: [
                  { stopId: 'PN', sequence: 1, arrivalTimeMs: now + 120_000 },
                  { stopId: 'CIR', sequence: 2, arrivalTimeMs: now + 900_000 },
                ],
              },
              stopIdx: 0,
            },
          ],
        ],
      ]),
    });

    const stationBoard = await routeService.getStopArrivals('PN', {
      feedId: 'trenitalia-rfi',
      lat: 45.062,
      lon: 7.678,
      includeSiblings: true,
    });
    expect(stationBoard.lineShapes.length).toBeGreaterThan(0);
    // Snapped multi-point railway shape (contains intermediate curve point 45.145, 7.645)
    expect(stationBoard.lineShapes[0].shape.length).toBe(3);
    expect(stationBoard.lineShapes[0].shape[1]).toEqual([45.145, 7.645]);

    const vehicleRoute = await routeService.getVehicleRoute('torino-gtt:8033', []);
    expect(vehicleRoute).not.toBeNull();
    // Stale 06:00 fallback stop schedule was re-anchored around current PC clock (~now + 60s at nextStop)
    expect(vehicleRoute!.nextStop?.id).toBe('S2');
    expect(Math.abs((vehicleRoute!.nextStop?.realTimeMs ?? 0) - (now + 60_000))).toBeLessThan(20_000);
    expect((vehicleRoute!.allStops[2].realTimeMs ?? 0) - (vehicleRoute!.allStops[1].realTimeMs ?? 0)).toBe(180_000);
  });

  it('snaps more than 5 station train branches concurrently without hitting the old 5-branch cutoff', async () => {
    const store = new InMemorySpatialStore(60_000);
    const now = Date.now();
    let fetchCount = 0;

    const routeGeom = new RouteGeometryService({
      enabled: true,
      fetchFn: (async () => {
        fetchCount++;
        return {
          ok: true,
          json: async () => ({
            code: 'Ok',
            routes: [
              {
                geometry: {
                  coordinates: [
                    [7.678, 45.062],
                    [7.72, 45.09],
                    [7.78, 45.13],
                  ],
                },
              },
            ],
          }),
        };
      }) as unknown as typeof fetch,
    });

    const routeService = new RouteService(
      store,
      [
        {
          id: 'trenitalia-rfi',
          operator: 'Trenitalia',
          city: 'Italia',
          url: 'http://localhost/rfi.pb',
          staticGtfsUrl: 'http://localhost/rfi.zip',
          tripUpdatesUrl: 'http://localhost/rfi-tu.pb',
          defaultType: 'train',
        },
      ],
      { maxStaticFeeds: 2, routeGeometry: routeGeom },
    );

    const stopLines = ['stop_id,stop_name,stop_lat,stop_lon', 'PN,Torino Porta Nuova,45.062,7.678'];
    const tripLines = ['route_id,service_id,trip_id,trip_headsign,direction_id'];
    const byTripId = new Map();
    const byStopPN: Array<{ entry: unknown; stopIdx: number }> = [];

    for (let i = 1; i <= 8; i++) {
      const sid = `D${i}`;
      const tid = `TR_${i}`;
      stopLines.push(`${sid},Destinazione ${i},45.${10 + i},${7.7 + i * 0.02}`);
      tripLines.push(`R_SFM,W,${tid},DEST ${i},0`);
      const entry = {
        tripId: tid,
        routeId: 'R_SFM',
        stopUpdates: [
          { stopId: 'PN', sequence: 1, arrivalTimeMs: now + i * 60_000 },
          { stopId: sid, sequence: 2, arrivalTimeMs: now + (i + 10) * 60_000 },
        ],
      };
      byTripId.set(tid, entry);
      byStopPN.push({ entry, stopIdx: 0 });
    }

    const railIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_SFM,REG,Regionale,2\n'],
        ['stops.txt', `${stopLines.join('\n')}\n`],
        ['trips.txt', `${tripLines.join('\n')}\n`],
      ]),
    );

    const caches = routeService as unknown as {
      staticCache: Map<string, unknown>;
      tripUpdatesCache: Map<string, unknown>;
    };
    caches.staticCache.set('trenitalia-rfi', railIdx);
    caches.tripUpdatesCache.set('trenitalia-rfi', {
      fetchedAt: now,
      byTripId,
      byVehicleId: new Map(),
      byStopId: new Map([['PN', byStopPN]]),
    });

    const board = await routeService.getStopArrivals('PN', {
      feedId: 'trenitalia-rfi',
      lat: 45.062,
      lon: 7.678,
      includeSiblings: true,
    });

    // All 8 branches attempted concurrent snapping (same destination geometry deduplicates later)
    expect(fetchCount).toBe(8);
    expect(board.lineShapes.length).toBeGreaterThan(0);
    expect(board.lineShapes[0].shape).toEqual([
      [45.062, 7.678],
      [45.09, 7.72],
      [45.13, 7.78],
    ]);
  });

  it('keeps surface static timetables and A->B transit routing working when metro overlay provider returns [] for surface stops', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT Torino',
          city: 'Torino',
          url: 'http://localhost/vp.pb',
          staticGtfsUrl: 'https://mock.test/gtt.zip',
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
        [
          'routes.txt',
          [
            'route_id,route_short_name,route_long_name,route_type',
            'R_M1,M1,Fermi - Bengasi,1',
            'R_58,58,Linea 58,3',
          ].join('\n'),
        ],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'M_PN,8200,METRO PORTA NUOVA,45.0628,7.6788',
            'BUS_PN,252,PORTA NUOVA,45.0622,7.6782',
            'BUS_CAS,471,CASTELLO,45.0710,7.6860',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R_58,W,T_58_1,BERTHOLLET,0',
            'R_58,W,T_58_2,BERTHOLLET,0',
          ].join('\n'),
        ],
      ]),
    );
    routeService.seedStaticIndex('torino-gtt', staticIdx);

    const now = Date.now();
    const romeParts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Europe/Rome',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).formatToParts(new Date(now));
    const partVal = (t: string) => Number(romeParts.find((p) => p.type === t)?.value ?? '0');
    const nowRomeSec = partVal('hour') * 3600 + partVal('minute') * 60 + partVal('second');

    // Overlay provider covers ONLY metro stop M_PN and returns [] for surface stops BUS_PN / BUS_CAS.
    routeService.registerScheduledStopProvider('torino-gtt', (stopId) => {
      if (stopId !== 'M_PN') return [];
      return [
        {
          tripId: 'M1_T1',
          vehicleId: 'torino-metro:M1_T1',
          vehicleType: 'metro',
          line: 'M1',
          destination: 'BENGASI',
          stopId: 'M_PN',
          scheduledTimeMs: now + 120_000,
          realTimeMs: now + 120_000,
          delaySec: 0,
          isLive: true,
          isPassed: false,
        },
      ];
    });

    const caches = routeService as unknown as {
      stopScheduleCache: Map<
        string,
        { createdAt: number; byTrip: Map<string, { sec: number; seq?: number }> }
      >;
    };
    caches.stopScheduleCache.set('torino-gtt:BUS_PN', {
      createdAt: now,
      byTrip: new Map([
        ['T_58_1', { sec: nowRomeSec + 300, seq: 1 }],
        ['T_58_2', { sec: nowRomeSec + 900, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('torino-gtt:BUS_CAS', {
      createdAt: now,
      byTrip: new Map([
        ['T_58_1', { sec: nowRomeSec + 720, seq: 6 }],
        ['T_58_2', { sec: nowRomeSec + 1320, seq: 6 }],
      ]),
    });

    const surfaceBoard = await routeService.getStopArrivals('BUS_PN', {
      feedId: 'torino-gtt',
      lat: 45.0622,
      lon: 7.6782,
      includeSiblings: false,
    });
    expect(surfaceBoard.arrivals.length).toBe(2);
    expect(surfaceBoard.arrivals.every((a) => a.line === '58' && !a.isLive)).toBe(true);

    const metroBoard = await routeService.getStopArrivals('M_PN', {
      feedId: 'torino-gtt',
      lat: 45.0628,
      lon: 7.6788,
      includeSiblings: false,
    });
    expect(metroBoard.arrivals.some((a) => a.line === 'M1' && a.isLive)).toBe(true);

    const itineraries = await routeService.queryTransitItineraries(
      { lat: 45.0621, lon: 7.6781, label: 'Porta Nuova' },
      { lat: 45.0711, lon: 7.6861, label: 'Castello' },
      now,
    );
    expect(itineraries.some((opt) => opt.legs.some((leg) => leg.line === '58'))).toBe(true);
  });

  it('estimates accurate platform/station access times without penalizing street bus stops', () => {
    // 1. Plain street bus/tram stop adds 0 artificial indoor penalty
    const streetBus = estimateStationEndpointAccess({
      stopId: '2534',
      stopName: 'Fermata 2534 - FILADELFIA',
      vehicleType: 'tram',
      externalLat: 45.039,
      externalLon: 7.651,
      direction: 'entry',
    });
    expect(streetBus.extraDurationSec).toBe(0);
    expect(streetBus.source).toBe('none');

    // 2. Metro stop adds realistic mezzanine/escalator access (~75s)
    const metroStop = estimateStationEndpointAccess({
      stopId: 'M_PN',
      stopName: 'METRO PORTA NUOVA',
      vehicleType: 'metro',
      externalLat: 45.061,
      externalLon: 7.678,
      direction: 'entry',
    });
    expect(metroStop.extraDurationSec).toBe(75);
    expect(metroStop.note).toContain('metro');

    // 3. Major railway hub scales accurately by platform track number when known
    const pnBin2 = estimateStationEndpointAccess({
      stopId: 'FS_PN',
      stopName: 'TORINO PORTA NUOVA',
      vehicleType: 'train',
      externalLat: 45.063,
      externalLon: 7.678,
      direction: 'entry',
      platformLabel: 'Bin. 2',
    });
    const pnBin14 = estimateStationEndpointAccess({
      stopId: 'FS_PN',
      stopName: 'TORINO PORTA NUOVA',
      vehicleType: 'train',
      externalLat: 45.063,
      externalLon: 7.678,
      direction: 'entry',
      platformLabel: 'Bin. 14',
    });
    expect(pnBin2.extraDurationSec).toBeGreaterThan(60);
    expect(pnBin14.extraDurationSec).toBeGreaterThan(pnBin2.extraDurationSec);
    expect(pnBin14.note).toContain('Bin. 14');

    // 4. Rail->Rail track subpass scales with track delta
    const subpass = estimateTransferPlatformAccess({
      fromStopId: 'FS_PN',
      toStopId: 'FS_PN',
      fromName: 'TORINO PORTA NUOVA',
      toName: 'TORINO PORTA NUOVA',
      fromLat: 45.0617,
      fromLon: 7.6791,
      toLat: 45.0617,
      toLon: 7.6791,
      fromType: 'train',
      toType: 'train',
      sameFeed: true,
      fromPlatformLabel: 'Bin. 2',
      toPlatformLabel: 'Bin. 12',
    });
    expect(subpass.extraDurationSec).toBe(165);
    expect(subpass.note).toContain('Bin. 2 → 12');

    // 5. GTFS Pathways overrides heuristics when present
    const idxWithPathways = buildCompactGtfsIndex(
      new Map([
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon,location_type,parent_station',
            'ST_HUB,Torino Porta Nuova,45.0617,7.6791,1,',
            'E1,Atrio Piazza Carlo Felice,45.0622,7.6789,2,ST_HUB',
            'P2,Binario 2,45.0615,7.6792,0,ST_HUB',
          ].join('\n'),
        ],
        [
          'pathways.txt',
          'pathway_id,from_stop_id,to_stop_id,pathway_mode,is_bidirectional,length,traversal_time\nw1,E1,P2,1,1,120,105\n',
        ],
        ['routes.txt', 'route_id,route_short_name,route_type\nREG,REG,2\n'],
        ['trips.txt', 'trip_id,route_id\nt1,REG\n'],
      ]),
    );
    const pwEntry = estimateStationEndpointAccess({
      index: idxWithPathways,
      stopId: 'P2',
      stopName: 'TORINO PORTA NUOVA',
      vehicleType: 'train',
      externalLat: 45.0625,
      externalLon: 7.679,
      direction: 'entry',
      platformLabel: 'Bin. 2',
    });
    expect(pwEntry.source).toBe('gtfs_pathways');
    expect(pwEntry.extraDurationSec).toBe(105);
  });

  it('finds same-brand rail-to-rail 1-transfer itineraries (RV -> RV) and multiple departures in queryTransitItineraries', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'italia-trenitalia',
          operator: 'Trenitalia',
          city: 'Italia',
          url: 'https://test.invalid/ti.pb',
          staticGtfsUrl: 'https://test.invalid/ti.zip',
          defaultType: 'train',
        },
      ],
      {
        maxStaticFeeds: 2,
        allowViaggiatreno: false,
        allowNetworkGeometry: false,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    // 2026-11-16 is a Monday; calendar covers whole year
    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_timezone\nTI,Trenitalia,Europe/Rome\n'],
        ['calendar.txt', 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20260101,20261231\n'],
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_RV,RV,Regionale Veloce,2\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon,location_type',
            'ST_A,Carmagnola,44.848,7.717,1',
            'ST_HUB,Torino Lingotto,45.026,7.656,1',
            'ST_B,Chivasso,45.188,7.887,1',
          ].join('\n'),
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R_RV,DAILY,T_LEG1_09,TORINO PORTA NUOVA,0',
            'R_RV,DAILY,T_LEG2_09,MILANO CENTRALE,0',
            'R_RV,DAILY,T_LEG1_10,TORINO PORTA NUOVA,0',
            'R_RV,DAILY,T_LEG2_10,MILANO CENTRALE,0',
          ].join('\n'),
        ],
      ]),
    );
    routeService.seedStaticIndex('italia-trenitalia', staticIdx);

    const depMs = Date.UTC(2026, 10, 16, 8, 0, 0); // 09:00 Europe/Rome
    const caches = routeService as unknown as {
      stopScheduleCache: Map<
        string,
        { createdAt: number; byTrip: Map<string, { sec: number; seq?: number }> }
      >;
      tripStopTimesCache: Map<
        string,
        Array<{ stopId: string; sequence: number; arrivalSec?: number }>
      >;
    };
    const nowReal = Date.now();
    caches.stopScheduleCache.set('italia-trenitalia:ST_A', {
      createdAt: nowReal,
      byTrip: new Map([
        ['T_LEG1_09', { sec: 9 * 3600 + 10 * 60, seq: 1 }],
        ['T_LEG1_10', { sec: 10 * 3600 + 10 * 60, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:ST_HUB', {
      createdAt: nowReal,
      byTrip: new Map([
        ['T_LEG1_09', { sec: 9 * 3600 + 28 * 60, seq: 2 }],
        ['T_LEG2_09', { sec: 9 * 3600 + 42 * 60, seq: 1 }],
        ['T_LEG1_10', { sec: 10 * 3600 + 28 * 60, seq: 2 }],
        ['T_LEG2_10', { sec: 10 * 3600 + 42 * 60, seq: 1 }],
      ]),
    });
    caches.stopScheduleCache.set('italia-trenitalia:ST_B', {
      createdAt: nowReal,
      byTrip: new Map([
        ['T_LEG2_09', { sec: 10 * 3600 + 8 * 60, seq: 2 }],
        ['T_LEG2_10', { sec: 11 * 3600 + 8 * 60, seq: 2 }],
      ]),
    });
    caches.tripStopTimesCache.set('italia-trenitalia:T_LEG1_09', [
      { stopId: 'ST_A', sequence: 1, arrivalSec: 9 * 3600 + 10 * 60 },
      { stopId: 'ST_HUB', sequence: 2, arrivalSec: 9 * 3600 + 28 * 60 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:T_LEG2_09', [
      { stopId: 'ST_HUB', sequence: 1, arrivalSec: 9 * 3600 + 42 * 60 },
      { stopId: 'ST_B', sequence: 2, arrivalSec: 10 * 3600 + 8 * 60 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:T_LEG1_10', [
      { stopId: 'ST_A', sequence: 1, arrivalSec: 10 * 3600 + 10 * 60 },
      { stopId: 'ST_HUB', sequence: 2, arrivalSec: 10 * 3600 + 28 * 60 },
    ]);
    caches.tripStopTimesCache.set('italia-trenitalia:T_LEG2_10', [
      { stopId: 'ST_HUB', sequence: 1, arrivalSec: 10 * 3600 + 42 * 60 },
      { stopId: 'ST_B', sequence: 2, arrivalSec: 11 * 3600 + 8 * 60 },
    ]);

    const plans = await routeService.queryTransitItineraries(
      { lat: 44.848, lon: 7.717, label: 'Carmagnola' },
      { lat: 45.188, lon: 7.887, label: 'Chivasso' },
      depMs,
      { maxOptions: 10 },
    );

    expect(plans.length).toBeGreaterThanOrEqual(2);
    const rvToRv = plans.filter((opt) => {
      const tLegs = opt.legs.filter((l) => l.mode === 'transit');
      return tLegs.length === 2 && tLegs[0].line === 'RV' && tLegs[1].line === 'RV';
    });
    expect(rvToRv.length).toBeGreaterThanOrEqual(2);
    const tLegsFirst = rvToRv[0].legs.filter((l) => l.mode === 'transit');
    expect(tLegsFirst[0].toName).toBe('Torino Lingotto');
    expect(tLegsFirst[1].fromName).toBe('Torino Lingotto');
    expect(rvToRv[0].departureMs).not.toBe(rvToRv[1].departureMs);
  });

  it('includes tomorrow scheduled trains in getStopArrivals at late hours (23:10 local)', async () => {
    vi.useFakeTimers();
    try {
      // 2026-11-16 23:10 Europe/Rome (CET UTC+1) = 22:10 UTC
      const lateNow = Date.UTC(2026, 10, 16, 22, 10, 0);
      vi.setSystemTime(lateNow);

      const store = new InMemorySpatialStore(60_000);
      const routeService = new RouteService(
        store,
        [
          {
            id: 'italia-trenitalia',
            operator: 'Trenitalia',
            city: 'Italia',
            url: 'https://test.invalid/ti.pb',
            staticGtfsUrl: 'https://test.invalid/ti.zip',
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
          ['agency.txt', 'agency_id,agency_name,agency_timezone\nTI,Trenitalia,Europe/Rome\n'],
          ['calendar.txt', 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20260101,20261231\n'],
          ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR_RV,RV,Regionale Veloce,2\n'],
          ['stops.txt', 'stop_id,stop_code,stop_name,stop_lat,stop_lon,location_type\nST_CARM,00601,CARMAGNOLA,44.848,7.717,1\n'],
          [
            'trips.txt',
            [
              'route_id,service_id,trip_id,trip_headsign,direction_id',
              'R_RV,DAILY,T_EARLY,TORINO PORTA NUOVA,0',
              'R_RV,DAILY,T_MORN,TORINO PORTA NUOVA,0',
              'R_RV,DAILY,T_LAST,TORINO PORTA NUOVA,0',
            ].join('\n'),
          ],
        ]),
      );
      routeService.seedStaticIndex('italia-trenitalia', staticIdx);

      const caches = routeService as unknown as {
        stopScheduleCache: Map<
          string,
          { createdAt: number; byTrip: Map<string, { sec: number; seq?: number }> }
        >;
      };
      caches.stopScheduleCache.set('italia-trenitalia:ST_CARM', {
        createdAt: lateNow,
        byTrip: new Map([
          ['T_EARLY', { sec: 5 * 3600 + 45 * 60, seq: 1 }],
          ['T_MORN', { sec: 6 * 3600 + 15 * 60, seq: 1 }],
          ['T_LAST', { sec: 23 * 3600 + 18 * 60, seq: 1 }],
        ]),
      });

      const res = await routeService.getStopArrivals('ST_CARM', { feedId: 'italia-trenitalia' });
      const upcoming = res.arrivals.filter((a) => !a.isPassed);
      const passed = res.arrivals.filter((a) => a.isPassed);

      // Should contain 23:18 today PLUS tomorrow's 05:45 and 06:15
      expect(upcoming.length).toBeGreaterThanOrEqual(3);
      const tomorrowStartMs = Date.UTC(2026, 10, 16, 23, 0, 0); // 2026-11-17 00:00 CET
      const tomorrowUpcoming = upcoming.filter((a) => (a.scheduledTimeMs ?? 0) >= tomorrowStartMs);
      expect(tomorrowUpcoming.length).toBeGreaterThanOrEqual(2);
      // Today's earlier trains should remain available as passed for "Mostra prima"
      expect(passed.length).toBeGreaterThanOrEqual(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never creates corrupted 1-minute legs from mismatched Viaggiatreno hints or asymmetric RT delays', async () => {
    const store = new InMemorySpatialStore(60_000);
    // Fake Viaggiatreno returning a bogus +390 min hint whose train number collides with Italo tripId digits
    const fakeViaggiatreno = {
      getStationTrainHints: async () =>
        new Map<string, ViaggiatrenoTrainHint>([
          [
            '9951',
            {
              trainNumber: '9951',
              category: 'REG',
              delayMin: 390,
              delaySec: 390 * 60,
              scheduledTimeMs: Date.UTC(2026, 10, 16, 17, 30, 0),
              realTimeMs: Date.UTC(2026, 10, 17, 0, 0, 0),
            },
          ],
        ]),
    } as unknown as ViaggiatrenoService;

    const routeService = new RouteService(
      store,
      [
        {
          id: 'italia-italo',
          operator: 'Italo NTV',
          city: 'Italia',
          url: 'https://test.invalid/italo.pb',
          staticGtfsUrl: 'https://test.invalid/italo.zip',
          defaultType: 'train',
        },
        {
          id: 'torino-gtt',
          operator: 'GTT',
          city: 'Torino',
          url: 'https://test.invalid/gtt.pb',
          staticGtfsUrl: 'https://test.invalid/gtt.zip',
          defaultType: 'bus',
        },
      ],
      {
        maxStaticFeeds: 2,
        allowViaggiatreno: true,
        viaggiatreno: fakeViaggiatreno,
        allowNetworkGeometry: false,
        routeGeometry: new RouteGeometryService({ enabled: false }),
      },
    );

    const gttIdx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_timezone\nGTT,GTT,Europe/Rome\n'],
        ['calendar.txt', 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20260101,20261231\n'],
        ['routes.txt', 'route_id,route_short_name,route_type\n4U,4,0\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon',
            'GTT_A,Stop A,45.050,7.670',
            'GTT_PN,Porta Nuova,45.062,7.679',
          ].join('\n'),
        ],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign\n4U,DAILY,T_GTT_1,PORTA NUOVA\n'],
      ]),
    );
    const italoIdx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_timezone\nNTV,Italo,Europe/Rome\n'],
        ['calendar.txt', 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\nDAILY,1,1,1,1,1,1,1,20260101,20261231\n'],
        ['routes.txt', 'route_id,route_short_name,route_type\nIT,Italo,2\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon,location_type',
            'IT_TO,Torino Porta Nuova,45.062,7.678,1',
            'IT_RM,Roma Termini,41.901,12.502,1',
          ].join('\n'),
        ],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign\nIT,DAILY,ITALO_9951,Roma Termini\n'],
      ]),
    );
    routeService.seedStaticIndex('torino-gtt', gttIdx);
    routeService.seedStaticIndex('italia-italo', italoIdx);

    // 2026-11-16 17:50 CET = 16:50 UTC; 25:00 CET = 2026-11-17 00:00 UTC
    vi.useFakeTimers();
    try {
      const nowMs = Date.UTC(2026, 10, 16, 16, 50, 0);
      vi.setSystemTime(nowMs);
      const caches = routeService as unknown as {
        stopScheduleCache: Map<
          string,
          { createdAt: number; byTrip: Map<string, { sec: number; seq?: number }> }
        >;
        tripStopTimesCache: Map<
          string,
          Array<{ stopId: string; sequence: number; arrivalSec?: number }>
        >;
        tripUpdatesCache: Map<string, unknown>;
      };
      caches.stopScheduleCache.set('torino-gtt:GTT_A', {
        createdAt: nowMs,
        byTrip: new Map([['T_GTT_1', { sec: 18 * 3600, seq: 1 }]]),
      });
      caches.stopScheduleCache.set('torino-gtt:GTT_PN', {
        createdAt: nowMs,
        byTrip: new Map([['T_GTT_1', { sec: 18 * 3600 + 10 * 60, seq: 2 }]]),
      });
      caches.tripStopTimesCache.set('torino-gtt:T_GTT_1', [
        { stopId: 'GTT_A', sequence: 1, arrivalSec: 18 * 3600 },
        { stopId: 'GTT_PN', sequence: 2, arrivalSec: 18 * 3600 + 10 * 60 },
      ]);
      caches.stopScheduleCache.set('italia-italo:IT_TO', {
        createdAt: nowMs,
        byTrip: new Map([['ITALO_9951', { sec: 18 * 3600 + 30 * 60, seq: 1 }]]),
      });
      caches.stopScheduleCache.set('italia-italo:IT_RM', {
        createdAt: nowMs,
        byTrip: new Map([['ITALO_9951', { sec: 25 * 3600, seq: 2 }]]),
      });
      caches.tripStopTimesCache.set('italia-italo:ITALO_9951', [
        { stopId: 'IT_TO', sequence: 1, arrivalSec: 18 * 3600 + 30 * 60 },
        { stopId: 'IT_RM', sequence: 2, arrivalSec: 25 * 3600 },
      ]);
      caches.tripUpdatesCache.set('italia-italo', {
        fetchedAt: nowMs,
        byTripId: new Map([
          [
            'ITALO_9951',
            {
              tripId: 'ITALO_9951',
              stopUpdates: [
                {
                  stopId: 'IT_TO',
                  arrivalTimeMs: Date.UTC(2026, 10, 17, 0, 0, 0),
                  delaySec: 390 * 60,
                },
                {
                  stopId: 'IT_RM',
                  arrivalTimeMs: Date.UTC(2026, 10, 17, 0, 0, 0),
                },
              ],
            },
          ],
        ]),
        byVehicleId: new Map(),
        byStopId: new Map(),
      });

      const plans = await routeService.queryTransitItineraries(
        { lat: 45.050, lon: 7.670, label: 'Stop A' },
        { lat: 41.901, lon: 12.502, label: 'Roma Termini' },
        nowMs,
        { maxOptions: 10 },
      );

      for (const opt of plans) {
        for (const leg of opt.legs) {
          if (leg.mode === 'transit') {
            expect(leg.durationSec).toBeGreaterThan(120);
            expect((leg.arrivalMs ?? 0) - (leg.departureMs ?? 0)).toBeGreaterThan(120_000);
          }
        }
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores protobuf default stopSequence === 0 so buses/trams at mid-route are not anchored at the terminus', async () => {
    const fixedNow = new Date('2026-11-23T11:15:00+01:00').getTime();
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);
    try {
      const store = new InMemorySpatialStore(60_000);
      // Vehicle physically near stop 3 (45.060, 7.680), while stopSequence is protobuf-default 0
      store.upsert({
        id: 'torino-gtt:9315',
        type: 'bus',
        callsign: 'Linea 2 · 9315',
        lat: 45.060,
        lon: 7.680,
        altitude: 0,
        speed: 8,
        heading: 180,
        updatedAt: fixedNow,
        meta: {
          operator: 'GTT Torino',
          city: 'Torino',
          routeId: '2',
          rawRouteId: '2U',
          tripId: 'T_2_1',
          stopSequence: 0,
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
          url: 'http://localhost/gtt.pb',
          staticGtfsUrl: 'https://mock.test/gtt.zip',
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
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n2U,2,Linea 2,3\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S1,1001,Capolinea Nord,45.090,7.680',
            'S2,1002,Fermata Intermedia 1,45.075,7.680',
            'S3,1003,Fermata Intermedia 2,45.060,7.680',
            'S4,1004,Capolinea Sud,45.040,7.680',
          ].join('\n'),
        ],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign,direction_id\n2U,W,T_2_1,CAPOLINEA SUD,0\n'],
      ]),
    );
    (routeService as unknown as { staticCache: Map<string, unknown> }).staticCache.set(
      'torino-gtt',
      staticIdx,
    );
    (routeService as unknown as { tripStopTimesCache: Map<string, unknown> }).tripStopTimesCache.set(
      'torino-gtt:T_2_1',
      [
        { stopId: 'S1', sequence: 1, arrivalSec: 40_000 },
        { stopId: 'S2', sequence: 2, arrivalSec: 40_300 },
        { stopId: 'S3', sequence: 3, arrivalSec: 40_600 },
        { stopId: 'S4', sequence: 4, arrivalSec: 40_900 },
      ],
    );

    const details = await routeService.getVehicleRoute('torino-gtt:9315');
    expect(details).not.toBeNull();
    expect(details!.previousStops.length).toBeGreaterThanOrEqual(2);
    expect(details!.nextStop?.id).toBe('S3');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps surface bus stops named "METRO ..." classified as bus in bbox and search unless served by metro trips', async () => {
    const store = new InMemorySpatialStore(60_000);
    const routeService = new RouteService(
      store,
      [
        {
          id: 'torino-gtt',
          operator: 'GTT Torino',
          city: 'Torino',
          url: 'http://localhost/gtt.pb',
          staticGtfsUrl: 'https://mock.test/gtt.zip',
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
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n101U,M1,Metro M1,1\n4N,4N,via Sacchi - strada del Drosso,3\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'BUS_PAL,2100,METRO PALEOCAPA,45.0612,7.6780',
            'M_PN,8200,METRO PORTA NUOVA,45.0620,7.6785',
          ].join('\n'),
        ],
      ]),
    );
    staticIdx.metroStopIds = new Set(['M_PN']);
    routeService.seedStaticIndex('torino-gtt', staticIdx);

    const bboxStops = await routeService.getStopsInBounds({
      minLat: 45.055,
      maxLat: 45.07,
      minLon: 7.67,
      maxLon: 7.69,
    });
    expect(bboxStops.find((s) => s.stopId === 'BUS_PAL')?.vehicleType).toBe('bus');
    expect(bboxStops.find((s) => s.stopId === 'M_PN')?.vehicleType).toBe('metro');

    const searched = await routeService.searchStops('metro paleocapa', 45.061, 7.678, 6);
    expect(searched.find((s) => s.stopId === 'BUS_PAL')?.vehicleType).toBe('bus');
  });

  it('resolves full stop sequence via fallback trip when live vehicle lacks a matching tripId', async () => {
    const store = new InMemorySpatialStore(60_000);
    const now = Date.now();
    store.upsert({
      id: 'torino-gtt:401',
      type: 'bus',
      callsign: 'Linea 4N',
      lat: 45.0618,
      lon: 7.6781,
      altitude: 0,
      speed: 6,
      heading: 90,
      updatedAt: now,
      meta: {
        operator: 'GTT Torino',
        city: 'Torino',
        routeId: '4N',
        rawRouteId: '4N',
        tripId: 'UNMATCHED_RT_TRIP',
        directionId: 0,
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
          url: 'http://localhost/gtt.pb',
          staticGtfsUrl: 'https://mock.test/gtt.zip',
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
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n4N,4N,via Sacchi - strada del Drosso,3\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_code,stop_name,stop_lat,stop_lon',
            'S_SACCHI,101,via Sacchi,45.0615,7.6775',
            'S_DROSSO,102,strada del Drosso,45.0150,7.6300',
          ].join('\n'),
        ],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign,direction_id\n4N,W,T_4N_FALLBACK,strada del Drosso,0\n'],
      ]),
    );
    routeService.seedStaticIndex('torino-gtt', staticIdx);
    (routeService as unknown as { tripStopTimesCache: Map<string, unknown> }).tripStopTimesCache.set(
      'torino-gtt:T_4N_FALLBACK',
      [
        { stopId: 'S_SACCHI', sequence: 1, arrivalSec: 36_000 },
        { stopId: 'S_DROSSO', sequence: 2, arrivalSec: 37_200 },
      ],
    );

    const details = await routeService.getVehicleRoute('torino-gtt:401');
    expect(details).not.toBeNull();
    expect(details!.routeLongName).toBe('via Sacchi - strada del Drosso');
    expect(details!.allStops.map((s) => s.id)).toEqual(['S_SACCHI', 'S_DROSSO']);
  });
});
