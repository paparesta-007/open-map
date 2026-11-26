import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../app.js';
import type { TransitFeedConfig } from '../config/transitFeeds.js';
import { AirportService } from '../services/airportService.js';
import { RouteService, deduplicateStationArrivals } from '../services/routeService.js';
import { TripPlannerService, estimateParkingSearchSec } from '../services/tripPlannerService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import { buildCompactGtfsIndex } from '../utils/gtfsParser.js';

describe('Unified Search, Nearby Hub & Multi-Modal Trip Planner A->B', () => {
  it('resolves fuzzy stops, transit lines, global live vehicles, and multi-modal A->B plans via HTTP API', async () => {
    const testFeed: TransitFeedConfig = {
      id: 'torino-gtt',
      operator: 'GTT',
      city: 'Torino',
      url: 'http://localhost/gtt-rt.pb',
      staticGtfsUrl: 'http://localhost/gtt-static.zip',
      defaultType: 'tram',
    };

    const mockFuel = {
      getStationsInBounds: () => ({
        extractedAt: '2026-11-14',
        totalStations: 1,
        stations: [
          {
            id: 'fuel-1',
            brand: 'Eni',
            name: 'Eni Corso Vittorio',
            city: 'Torino',
            lat: 45.062,
            lon: 7.676,
            prices: [{ fuel: 'Benzina', price: 1.789, isSelf: true }],
          },
        ],
      }),
      findNearestStation: () => ({
        id: 'fuel-1',
        brand: 'Eni',
        name: 'Eni Corso Vittorio',
        city: 'Torino',
        lat: 45.062,
        lon: 7.676,
        prices: [{ fuel: 'Benzina', price: 1.789, isSelf: true }],
      }),
      searchStations: () => [],
      getStationById: () => undefined,
      getExtractedAt: () => '2026-11-14',
    } as any;

    const mockParking = {
      getParkingsInBounds: () => ({
        total: 1,
        sources: {} as any,
        parkings: [
          {
            id: 'pk-1',
            source: 'torino-5t' as const,
            name: 'Parcheggio Roma - San Carlo',
            city: 'Torino',
            lat: 45.0695,
            lon: 7.6845,
            freeSpots: 42,
            occupiedSpots: 158,
            totalSpots: 200,
            occupancyPct: 79,
            availability: 'ok' as const,
          },
        ],
      }),
      searchParkings: () => [
        {
          id: 'pk-1',
          source: 'torino-5t' as const,
          name: 'Parcheggio Roma - San Carlo',
          city: 'Torino',
          lat: 45.0695,
          lon: 7.6845,
          freeSpots: 42,
          occupiedSpots: 158,
          totalSpots: 200,
          occupancyPct: 79,
          availability: 'ok' as const,
        },
      ],
      getSummary: () => ({ total: 1, sources: {} as any }),
      getParkingById: () => undefined,
    } as any;

    const mockGbfs = {
      getMicromobilityInBounds: async () => ({
        total: 1,
        systems: [],
        items: [
          {
            id: 'lime:123',
            systemId: 'lime-torino',
            operator: 'Lime',
            brandKey: 'lime' as const,
            city: 'Torino',
            category: 'scooter' as const,
            name: 'Lime #123',
            lat: 45.0615,
            lon: 7.6785,
            batteryPct: 88,
            rangeMeters: 24000,
            freeBikes: null,
            freeDocks: null,
            capacity: null,
          },
        ],
      }),
      searchItems: () => [],
      getItemById: () => undefined,
    } as any;

    const ctx = await createServerApp({
      feeds: [testFeed],
      fuelPriceService: mockFuel,
      parkingService: mockParking,
      gbfsService: mockGbfs,
    });

    const staticIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\n4,4,Falchera - Drosso,0\n'],
        [
          'stops.txt',
          'stop_id,stop_name,stop_code,stop_lat,stop_lon\n' +
            'S1,PORTA NUOVA,1001,45.0622,7.6782\n' +
            'S2,PIAZZA CASTELLO,1002,45.0706,7.6868\n',
        ],
        ['trips.txt', 'trip_id,route_id,service_id,trip_headsign,shape_id,direction_id\nT4,4,S1,Falchera,SH4,0\n'],
        [
          'shapes.txt',
          'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH4,45.0622,7.6782,1\nSH4,45.0660,7.6820,2\nSH4,45.0706,7.6868,3\n',
        ],
      ]),
    );
    ctx.routeService.seedStaticIndex('torino-gtt', staticIdx);

    const now = Date.now();
    ctx.store.upsert({
      id: 'italia-trenitalia:FR9514',
      type: 'train',
      callsign: 'FR 9514',
      lat: 44.5,
      lon: 11.3,
      altitude: 0,
      speed: 68,
      heading: 0,
      updatedAt: now,
      meta: { operator: 'Trenitalia', routeId: 'FR', city: 'Bologna' },
    });

    // Scheduled tram departures so direct public transit appears in A->B plan
    ctx.routeService.registerScheduledStopProvider('torino-gtt', (stopId, _fid, ts) => {
      if (stopId === 'S1') {
        return [
          {
            tripId: 'T4',
            vehicleType: 'tram',
            line: '4',
            destination: 'Falchera',
            scheduledTimeMs: ts + 3 * 60_000,
            realTimeMs: ts + 3 * 60_000,
            isLive: true,
          },
        ];
      }
      if (stopId === 'S2') {
        return [
          {
            tripId: 'T4',
            vehicleType: 'tram',
            line: '4',
            destination: 'Falchera',
            scheduledTimeMs: ts + 10 * 60_000,
            realTimeMs: ts + 10 * 60_000,
            isLive: true,
          },
        ];
      }
      return [];
    });

    // 1. Unified search (fuzzy stop typo + line search + global vehicle + local city place + parking)
    const searchRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/search?q=prta%20nuva&remotePlaces=0&lat=45.065&lon=7.68',
    });
    expect(searchRes.statusCode).toBe(200);
    const searchJson = searchRes.json();
    expect(searchJson.stops.some((s: any) => s.stopName === 'PORTA NUOVA')).toBe(true);

    const routeSearchRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/search?q=FR%209514&remotePlaces=0',
    });
    expect(routeSearchRes.statusCode).toBe(200);
    expect(routeSearchRes.json().vehicles[0]?.id).toBe('italia-trenitalia:FR9514');

    const lineSearchRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/routes/search?q=Falchera',
    });
    expect(lineSearchRes.statusCode).toBe(200);
    expect(lineSearchRes.json().routes[0]?.line).toBe('4');

    const coordSearchRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/search?q=45.0703,%207.6869&remotePlaces=0',
    });
    expect(coordSearchRes.statusCode).toBe(200);
    const coordPlaces = coordSearchRes.json().places;
    expect(coordPlaces[0]?.kind).toBe('coordinate');
    expect(coordPlaces[0]?.lat).toBeCloseTo(45.0703, 4);
    expect(coordPlaces[0]?.lon).toBeCloseTo(7.6869, 4);

    const reverseRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/reverse?lat=45.0703&lon=7.6869&name=Punto%20Test',
    });
    expect(reverseRes.statusCode).toBe(200);
    expect(reverseRes.json().place?.name).toBe('Punto Test');

    // 2. Multi-modal A->B Plan returns ALL options: transit (Linea 4), car + park, bike, micromobility (Lime), walk
    const planRes = await ctx.fastify.inject({
      method: 'GET',
      url: `/api/plan?fromLat=45.0621&fromLon=7.6781&fromName=Porta+Nuova&toLat=45.0708&toLon=7.6870&toName=Piazza+Castello&departureMs=${now}`,
    });
    expect(planRes.statusCode).toBe(200);
    const plan = planRes.json();
    const modes = plan.options.map((o: any) => o.modeSummary);
    expect(modes).toContain('transit');
    expect(modes).toContain('car');
    expect(modes).toContain('car_park');
    expect(modes).toContain('bike');
    expect(modes).toContain('micromobility');
    expect(modes).toContain('walk');

    const transitOpt = plan.options.find((o: any) => o.modeSummary === 'transit');
    expect(transitOpt.title).toContain('4');
    expect(transitOpt.tags).toContain('direct');
    expect(typeof plan.computedAtMs).toBe('number');

    // 2b. Arrival-deadline planning (?arriveByMs=...)
    const arriveByTarget = now + 20 * 60_000;
    const arrivePlanRes = await ctx.fastify.inject({
      method: 'GET',
      url: `/api/plan?fromLat=45.0621&fromLon=7.6781&toLat=45.0708&toLon=7.6870&arriveByMs=${arriveByTarget}`,
    });
    expect(arrivePlanRes.statusCode).toBe(200);
    expect(arrivePlanRes.json().arriveByMs).toBe(arriveByTarget);

    // 3. All-modes area directory + full line timetable HTTP endpoints
    const areaLinesRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/lines/area?minLat=45.05&maxLat=45.08&minLon=7.67&maxLon=7.70&limit=30',
    });
    expect(areaLinesRes.statusCode).toBe(200);
    expect(areaLinesRes.json().lines.some((l: any) => l.feedId === 'torino-gtt' && l.line === '4')).toBe(
      true,
    );

    const timetableRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/lines/timetable?feedId=torino-gtt&line=4',
    });
    expect(timetableRes.statusCode).toBe(200);
    const ttJson = timetableRes.json();
    expect(ttJson.line).toBe('4');
    expect(ttJson.directions.length).toBeGreaterThanOrEqual(1);

    // 4. Nearby hub aggregates stops + next arrivals, cheapest fuel, free parking, and sharing
    const nearbyRes = await ctx.fastify.inject({
      method: 'GET',
      url: '/api/nearby?lat=45.062&lon=7.678&radius=1200',
    });
    expect(nearbyRes.statusCode).toBe(200);
    const nearby = nearbyRes.json();
    expect(nearby.stops.length).toBeGreaterThanOrEqual(1);
    expect(nearby.cheapestFuel?.bestPrice).toBe(1.789);
    expect(nearby.bestParking?.parking.freeSpots).toBe(42);
    expect(nearby.nearestSharing?.item.operator).toBe('Lime');

    await ctx.fastify.close();
  });

  it('snaps train A->B leg geometry to railway tracks when GTFS shapes.txt is absent', async () => {
    const railFeed: TransitFeedConfig = {
      id: 'italia-trenitalia',
      operator: 'Trenitalia',
      city: 'Italia',
      url: 'http://localhost/trenitalia-rt.pb',
      staticGtfsUrl: 'http://localhost/trenitalia-static.zip',
      defaultType: 'train',
    };

    const snappedCoords: Array<[number, number]> = [
      [45.0621, 7.6781],
      [44.9912, 7.6854],
      [44.9183, 7.6991],
      [44.8472, 7.7191],
    ];
    const snapSpy = vi.fn(async () => snappedCoords);

    const store = new InMemorySpatialStore();
    const svc = new RouteService(store, [railFeed], {
      routeGeometry: { snapStopsToNetwork: snapSpy } as any,
    });

    const railIdx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nSFM4,SFM4,Torino - Alba,2\n'],
        [
          'stops.txt',
          'stop_id,stop_name,stop_code,stop_lat,stop_lon\n' +
            'TO_PN,TORINO PORTA NUOVA,0001,45.0621,7.6781\n' +
            'CARM,CARMAGNOLA,0002,44.8472,7.7191\n',
        ],
        ['trips.txt', 'trip_id,route_id,service_id,trip_headsign,direction_id\nTR1,SFM4,W,Alba,0\n'],
      ]),
    );
    svc.seedStaticIndex('italia-trenitalia', railIdx);

    const now = Date.now();
    svc.registerScheduledStopProvider('italia-trenitalia', (stopId, _fid, ts) => {
      if (stopId === 'TO_PN') {
        return [
          {
            tripId: 'TR1',
            vehicleType: 'train',
            line: 'SFM4',
            destination: 'Alba',
            scheduledTimeMs: ts + 5 * 60_000,
            realTimeMs: ts + 5 * 60_000,
            isLive: true,
          },
        ];
      }
      if (stopId === 'CARM') {
        return [
          {
            tripId: 'TR1',
            vehicleType: 'train',
            line: 'SFM4',
            destination: 'Alba',
            scheduledTimeMs: ts + 29 * 60_000,
            realTimeMs: ts + 29 * 60_000,
            isLive: true,
          },
        ];
      }
      return [];
    });

    const options = await svc.queryTransitItineraries(
      { lat: 45.0621, lon: 7.6781 },
      { lat: 44.8472, lon: 7.7191 },
      now,
      { maxOptions: 6 },
    );

    const trainOpt = options.find((opt) =>
      opt.legs.some((l) => l.mode === 'transit' && l.vehicleType === 'train'),
    );
    expect(trainOpt).toBeDefined();
    expect(snapSpy).toHaveBeenCalled();
    const trainLeg = trainOpt!.legs.find((l) => l.mode === 'transit' && l.vehicleType === 'train');
    expect(trainLeg?.shape).toEqual(snappedCoords);
  });

  it('scales parking search by free spots, omits car_park without live spots, enforces realistic bike/walk speed, and puts bike/sharing last', async () => {
    expect(estimateParkingSearchSec(4)).toBeGreaterThan(estimateParkingSearchSec(10));
    expect(estimateParkingSearchSec(10)).toBeGreaterThan(estimateParkingSearchSec(45));
    expect(estimateParkingSearchSec(45)).toBeGreaterThanOrEqual(estimateParkingSearchSec(150));

    const store = new InMemorySpatialStore();
    const routeService = new RouteService(store, []);
    const airportService = new AirportService(store);

    let liveSpots: number | null = 8;
    const planner = new TripPlannerService({
      store,
      routeService,
      airportService,
      fuelPriceService: { findNearestStation: () => null } as any,
      gbfsService: {
        getMicromobilityInBounds: async () => ({
          total: 1,
          systems: [],
          items: [
            {
              id: 'lime:999',
              systemId: 'lime-torino',
              operator: 'Lime',
              brandKey: 'lime',
              city: 'Torino',
              category: 'scooter',
              name: 'Lime #999',
              lat: 45.0622,
              lon: 7.6782,
              batteryPct: 90,
              rangeMeters: 22000,
              freeBikes: null,
              freeDocks: null,
              capacity: null,
            },
          ],
        }),
      } as any,
      parkingService: {
        getParkingsInBounds: () => ({
          total: liveSpots !== null ? 1 : 0,
          sources: {} as any,
          parkings:
            liveSpots !== null
              ? [
                  {
                    id: 'pk-live',
                    source: 'torino-5t' as const,
                    name: 'Porta Nuova Garage',
                    city: 'Torino',
                    lat: 45.1065,
                    lon: 7.724,
                    freeSpots: liveSpots,
                    occupiedSpots: 200 - liveSpots,
                    totalSpots: 200,
                    occupancyPct: Math.round(((200 - liveSpots) / 200) * 100),
                    availability: liveSpots <= 10 ? ('low' as const) : ('ok' as const),
                  },
                ]
              : [],
        }),
      } as any,
      allowRemoteOsrm: false,
    });

    // ~6.2 km straight / ~7.7 km road/bike distance
    const planFew = await planner.planTrip(
      { lat: 45.0621, lon: 7.6781, name: 'Origine' },
      { lat: 45.106, lon: 7.7235, name: 'Destinazione' },
    );

    const carDirect = planFew.options.find((o) => o.modeSummary === 'car');
    const carParkFew = planFew.options.find((o) => o.modeSummary === 'car_park');
    const bikeOpt = planFew.options.find((o) => o.modeSummary === 'bike');
    const sharingOpt = planFew.options.find((o) => o.modeSummary === 'micromobility');

    expect(carDirect?.parkingSearchSec).toBeUndefined();
    expect(carParkFew).toBeDefined();
    expect(carParkFew?.parkingSearchSec).toBe(300);
    expect(carParkFew?.selectedParking?.freeSpots).toBe(8);
    expect(bikeOpt).toBeDefined();
    expect(sharingOpt).toBeDefined();

    // Realistic urban bike speed (~14.5 km/h): ~7.7 km must be >= 25 min, never ~12 min
    expect(bikeOpt!.totalDurationSec).toBeGreaterThanOrEqual(25 * 60);

    // Bike & sharing must be placed at the bottom of options
    const n = planFew.options.length;
    const bottomTwo = planFew.options.slice(n - 2).map((o) => o.modeSummary);
    expect(bottomTwo).toContain('bike');
    expect(bottomTwo).toContain('micromobility');
    expect(planFew.options[n - 2].totalDurationSec).toBeLessThanOrEqual(
      planFew.options[n - 1].totalDurationSec,
    );

    // Plenty of free spots -> shorter search penalty than 8 free spots
    liveSpots = 85;
    const planMany = await planner.planTrip(
      { lat: 45.0621, lon: 7.6781, name: 'Origine' },
      { lat: 45.106, lon: 7.7235, name: 'Destinazione' },
    );
    const carParkMany = planMany.options.find((o) => o.modeSummary === 'car_park');
    expect(carParkMany?.parkingSearchSec).toBeLessThan(carParkFew!.parkingSearchSec!);

    // No live parking spots -> omit car_park option completely
    liveSpots = null;
    const planNoLive = await planner.planTrip(
      { lat: 45.0621, lon: 7.6781, name: 'Origine' },
      { lat: 45.106, lon: 7.7235, name: 'Destinazione' },
    );
    expect(planNoLive.options.some((o) => o.modeSummary === 'car_park')).toBe(false);
    expect(planNoLive.options.some((o) => o.modeSummary === 'car')).toBe(true);
  });

  it('prefers early alighting closest to transfer hub over downstream backtracking and keeps RV trains despite local REG bucket congestion', async () => {
    const store = new InMemorySpatialStore();
    const rs = new RouteService(store, [
      {
        id: 'torino-gtt',
        enabled: true,
        operator: 'GTT Torino',
        city: 'Torino',
        country: 'IT',
        providerType: 'gtfs-rt',
        url: 'http://localhost/rt',
        staticGtfsUrl: 'http://localhost/static-gtt.zip',
        defaultType: 'tram',
        coverageBbox: { minLat: 44.85, maxLat: 45.28, minLon: 7.42, maxLon: 7.95 },
      },
      {
        id: 'italia-trenitalia',
        enabled: true,
        operator: 'Trenitalia',
        city: 'Rete Nazionale',
        country: 'IT',
        providerType: 'gtfs-rt',
        url: 'http://localhost/rt-ti',
        staticGtfsUrl: 'http://localhost/static-ti.zip',
        defaultType: 'train',
        coverageBbox: { minLat: 36.5, maxLat: 47.2, minLon: 6.5, maxLon: 18.6 },
      },
    ]);

    const nowMs = Date.now();
    const gttIdx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_url,agency_timezone\nGTT,GTT Torino,http://gtt.to.it,Europe/Rome\n'],
        ['routes.txt', 'route_id,route_short_name,route_long_name,route_type\nR9,9,Linea 9,0\n'],
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon',
            'GTT_OSP,Fermata 185 - OSPEDALE AMEDEO DI SAVOIA,45.08926,7.65932',
            // Directly at Porta Nuova (~210m from train station centroid)
            'GTT_PN,Fermata 39 - PORTA NUOVA,45.06256,7.67898',
            // Two stops further downstream (~730m walk BACK to Porta Nuova!)
            'GTT_MC,Fermata 777 - MADAMA CRISTINA,45.06063,7.68456',
          ].join('\n') + '\n',
        ],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign,direction_id\nR9,S1,GTT_9_TRIP,TORINO EXPO,0\n'],
      ]),
    );

    const tiIdx = buildCompactGtfsIndex(
      new Map([
        ['agency.txt', 'agency_id,agency_name,agency_url,agency_timezone\nTI,Trenitalia,http://trenitalia.com,Europe/Rome\n'],
        [
          'routes.txt',
          [
            'route_id,route_short_name,route_long_name,route_type',
            'R_RV,RV,Regionale Veloce,2',
            'R_REG,REG,Regionale,2',
          ].join('\n') + '\n',
        ],
        [
          'stops.txt',
          [
            'stop_id,stop_name,stop_lat,stop_lon',
            'TI_TPN,TORINO PORTA NUOVA,45.06097,7.67747',
            'TI_SAV,SAVONA,44.308,8.481',
            'TI_GEN,GENOVA PIAZZA PRINCIPE,44.417,8.921',
          ].join('\n') + '\n',
        ],
        [
          'trips.txt',
          [
            'route_id,service_id,trip_id,trip_headsign,direction_id',
            'R_RV,S1,TI_RV_2127,GENOVA BRIGNOLE,0',
            'R_REG,S1,TI_REG_1,GENOVA BRIGNOLE,0',
            'R_REG,S1,TI_REG_2,GENOVA BRIGNOLE,0',
          ].join('\n') + '\n',
        ],
      ]),
    );

    rs.seedStaticIndex('torino-gtt', gttIdx);
    rs.seedStaticIndex('italia-trenitalia', tiIdx);

    const { getZonedDayInfo } = await import('../utils/gtfsParser.js');
    const dayInfo = getZonedDayInfo('Europe/Rome', nowMs);
    const secOffset = (minFromNow: number) =>
      Math.max(60, Math.round((nowMs - dayInfo.midnightEpochMs) / 1000) + minFromNow * 60);

    const gttOspSec = secOffset(10);
    const gttPnSec = secOffset(30);
    const gttMcSec = secOffset(33);
    const rvDepSec = secOffset(45);
    const rvArrSec = secOffset(165);
    const regArrSec = secOffset(160);

    const rsAny = rs as any;
    rsAny.tripStopTimesCache.set('torino-gtt:GTT_9_TRIP', [
      { stopId: 'GTT_OSP', sequence: 1, arrivalSec: gttOspSec },
      { stopId: 'GTT_PN', sequence: 2, arrivalSec: gttPnSec },
      { stopId: 'GTT_MC', sequence: 3, arrivalSec: gttMcSec },
    ]);
    rsAny.tripStopTimesCache.set('italia-trenitalia:TI_RV_2127', [
      { stopId: 'TI_TPN', sequence: 1, arrivalSec: rvDepSec },
      { stopId: 'TI_GEN', sequence: 2, arrivalSec: rvArrSec },
    ]);
    rsAny.tripStopTimesCache.set('italia-trenitalia:TI_REG_1', [
      { stopId: 'TI_SAV', sequence: 1, arrivalSec: regArrSec - 3000 },
      { stopId: 'TI_GEN', sequence: 2, arrivalSec: regArrSec },
    ]);
    rsAny.tripStopTimesCache.set('italia-trenitalia:TI_REG_2', [
      { stopId: 'TI_SAV', sequence: 1, arrivalSec: regArrSec - 2900 },
      { stopId: 'TI_GEN', sequence: 2, arrivalSec: regArrSec + 60 },
    ]);

    rs.registerScheduledStopProvider('torino-gtt', (stopId) =>
      stopId === 'GTT_OSP'
        ? [
            {
              line: '9',
              operator: 'GTT Torino',
              vehicleType: 'tram',
              tripId: 'GTT_9_TRIP',
              destination: 'TORINO EXPO',
              scheduledTimeMs: dayInfo.midnightEpochMs + gttOspSec * 1000,
              realTimeMs: dayInfo.midnightEpochMs + gttOspSec * 1000,
              isLive: false,
            },
          ]
        : [],
    );

    rs.registerScheduledStopProvider('italia-trenitalia', (stopId) => {
      if (stopId !== 'TI_GEN') return [];
      return [
        {
          line: 'REG',
          operator: 'Trenitalia',
          vehicleType: 'train',
          tripId: 'TI_REG_1',
          destination: 'GENOVA BRIGNOLE',
          scheduledTimeMs: dayInfo.midnightEpochMs + regArrSec * 1000,
          isLive: false,
        },
        {
          line: 'REG',
          operator: 'Trenitalia',
          vehicleType: 'train',
          tripId: 'TI_REG_2',
          destination: 'GENOVA BRIGNOLE',
          scheduledTimeMs: dayInfo.midnightEpochMs + (regArrSec + 60) * 1000,
          isLive: false,
        },
        {
          line: 'RV',
          operator: 'Trenitalia',
          vehicleType: 'train',
          tripId: 'TI_RV_2127',
          destination: 'GENOVA BRIGNOLE',
          scheduledTimeMs: dayInfo.midnightEpochMs + rvArrSec * 1000,
          isLive: false,
        },
      ];
    });

    const opts = await rs.queryTransitItineraries(
      { lat: 45.08926, lon: 7.65932, name: 'Ospedale Amedeo' },
      { lat: 44.417, lon: 8.921, name: 'Genova Piazza Principe' },
      nowMs,
    );

    expect(opts.length).toBeGreaterThanOrEqual(1);
    const first = opts[0];
    expect(first.legs.some((l) => l.line === '9')).toBe(true);
    expect(first.legs.some((l) => l.line === 'RV')).toBe(true);
    const tramLeg = first.legs.find((l) => l.line === '9');
    expect(tramLeg?.toName).toContain('PORTA NUOVA');
    // Must NEVER choose Madama Cristina backtracking for the same trip
    expect(opts.some((o) => o.legs.some((l) => l.toName.includes('MADAMA CRISTINA')))).toBe(false);
  });

  it('matches railway stations when searching with "stazione" and disables flight options', async () => {
    const reg: TransitFeedConfig[] = [
      {
        id: 'italia-trenitalia',
        operator: 'Trenitalia',
        city: 'Rete Nazionale',
        defaultType: 'train',
        url: 'http://localhost/ti.pb',
      },
      {
        id: 'torino-gtt',
        operator: 'GTT',
        city: 'Torino',
        defaultType: 'bus',
        url: 'http://localhost/gtt.pb',
      },
    ];

    const store = new InMemorySpatialStore();
    const rs = new RouteService(store, reg);
    rs.seedStaticIndex('italia-trenitalia', {
      stops: new Map([
        ['00601', { name: 'CARMAGNOLA', code: '00601', lat: 44.8485, lon: 7.7174 }],
        ['08409', { name: 'ROMA TERMINI', code: '08409', lat: 41.9009, lon: 12.502 }],
        ['00219', { name: 'TORINO PORTA NUOVA', code: '00219', lat: 45.0616, lon: 7.6789 }],
      ]),
      routes: new Map([['FR', { shortName: 'FR', longName: 'Frecciarossa', routeType: 2 }]]),
      trips: new Map([
        [
          'T_FR_9759',
          {
            routeId: 'FR',
            serviceId: 'S1',
            headsign: 'TRIESTE CENTRALE / VENEZIA S.LUCIA',
          },
        ],
      ]),
      calendar: new Map(),
      calendarDates: new Map(),
      shapes: new Map(),
    });

    rs.seedStaticIndex('torino-gtt', {
      stops: new Map([
        ['16397', { name: 'Fermata 16397 - CARMAGNOLA (STAZIONE FS)', code: '16397', lat: 44.847, lon: 7.717 }],
      ]),
      routes: new Map(),
      trips: new Map(),
      calendar: new Map(),
      calendarDates: new Map(),
      shapes: new Map(),
    });

    // 1. "carmagnola stazione" -> must rank Trenitalia train station above bus stop
    const stopsCarm = await rs.searchStops('carmagnola stazione');
    expect(stopsCarm.length).toBeGreaterThanOrEqual(1);
    expect(stopsCarm[0].stopName).toBe('CARMAGNOLA');
    expect(stopsCarm[0].vehicleType).toBe('train');

    // 2. "stazione termini" -> must match ROMA TERMINI train station
    const stopsTerm = await rs.searchStops('stazione termini');
    expect(stopsTerm.length).toBeGreaterThanOrEqual(1);
    expect(stopsTerm[0].stopName).toBe('ROMA TERMINI');
    expect(stopsTerm[0].vehicleType).toBe('train');

    // 3. Dual destination high-speed train check
    const arrivals = deduplicateStationArrivals(
      [
        {
          feedId: 'italia-trenitalia',
          line: 'FR 9759',
          destination: 'TRIESTE CENTRALE / VENEZIA S.LUCIA',
          vehicleType: 'train',
          scheduledTimeMs: Date.now() + 600_000,
          realTimeMs: Date.now() + 600_000,
          tripId: 'T_FR_9759',
        },
      ],
      true,
    );
    expect(arrivals.length).toBe(1);
    expect(arrivals[0].destination).toBe('TRIESTE CENTRALE');

    // 4. Trip planner must never generate flight options
    const planner = new TripPlannerService({
      store,
      routeService: rs,
      airportService: new AirportService(),
      fuelPriceService: { findNearestStation: () => null } as any,
      gbfsService: { getMicromobilityInBounds: async () => ({ total: 0, systems: [], items: [] }) } as any,
      parkingService: { getParkingsInBounds: () => ({ total: 0, parkings: [] }) } as any,
    });
    const plan = await planner.planTrip(
      { lat: 44.8485, lon: 7.7174, name: 'Carmagnola' },
      { lat: 41.9009, lon: 12.502, name: 'Roma Termini' },
      { departureMs: Date.now() },
    );
    expect(plan.options.some((o) => o.modeSummary === 'flight')).toBe(false);
  });
});
