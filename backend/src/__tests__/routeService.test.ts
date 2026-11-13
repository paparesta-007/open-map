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
});
