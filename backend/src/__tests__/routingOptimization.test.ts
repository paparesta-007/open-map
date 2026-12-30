import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GtfsSqliteStore } from '../services/gtfsSqliteStore.js';
import {
  enrichTripOptions,
  rankAndFilterTripOptions,
  TripPlannerService,
} from '../services/tripPlannerService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import type { TripOption } from '../types.js';
import {
  getActiveServiceIdsWithFallback,
  getExpiredSubscheduleServiceIds,
  type CompactGtfsIndex,
} from '../utils/gtfsParser.js';

describe('Routing optimization (Q1 2-transfer SQLite, S5 dedup, M1 Park&Ride, M2 Sharing+Transit, tolls)', () => {
  const tmpDirs: string[] = [];

  afterEach(() => {
    while (tmpDirs.length > 0) {
      fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('finds connecting middle trips across A2 SQLite patterns (Q1)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-q1-'));
    tmpDirs.push(dir);
    const store = new GtfsSqliteStore({ cacheDir: dir, enabled: true });

    const idx: CompactGtfsIndex = {
      routes: new Map([['M1', { shortName: 'M1', longName: 'Fermi - Bengasi', routeType: 1 }]]),
      stops: new Map([
        ['A', { name: 'Fermi', lat: 45.076, lon: 7.581 }],
        ['B', { name: 'Porta Susa', lat: 45.072, lon: 7.665 }],
        ['C', { name: 'Porta Nuova', lat: 45.062, lon: 7.678 }],
        ['D', { name: 'Lingotto', lat: 45.032, lon: 7.663 }],
      ]),
      trips: new Map([
        ['M1_T1', { routeId: 'M1', headsign: 'Bengasi', shapeId: '', directionId: 0, serviceId: 'SVC' }],
        ['M1_T2', { routeId: 'M1', headsign: 'Bengasi', shapeId: '', directionId: 0, serviceId: 'SVC' }],
      ]),
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['SVC', { days: [true, true, true, true, true, true, true], startDate: '20260101', endDate: '20261231' }],
      ]),
      createdAt: Date.now(),
    };
    const url = 'https://example.com/q1.zip';
    await store.saveCompactIndex('torino-q1', url, idx);

    const Database = (await import('better-sqlite3')).default;
    const keyDir = fs.readdirSync(dir).find((d) => d.startsWith('url_'))!;
    const dbPath = path.join(dir, keyDir, 'gtfs.sqlite');
    const raw = new Database(dbPath);
    raw.exec(`
      CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, seq INTEGER NOT NULL, arrival_sec INTEGER);
      INSERT INTO stop_times VALUES
        ('M1_T1', 'A', 1, 32400), ('M1_T1', 'B', 2, 32880), ('M1_T1', 'C', 3, 33120), ('M1_T1', 'D', 4, 33480),
        ('M1_T2', 'A', 1, 33000), ('M1_T2', 'B', 2, 33480), ('M1_T2', 'C', 3, 33720), ('M1_T2', 'D', 4, 34080);
      UPDATE meta SET value = '1' WHERE key = 'stopTimesReady';
      UPDATE meta SET value = '1' WHERE key = 'stopTimesSchemaVersion';
    `);
    raw.close();

    store.compactV1FileToV2(dbPath);
    const hits = store.findConnectingPatternTrips('torino-q1', ['B'], ['D'], 32700, 34000, new Set(['SVC']), 5);
    expect(hits.length).toBeGreaterThanOrEqual(1);
    expect(hits[0].tripId).toBe('M1_T1');
    expect(hits[0].boardStopId).toBe('B');
    expect(hits[0].alightStopId).toBe('D');
    expect(hits[0].boardSec).toBe(32880);
    expect(hits[0].alightSec).toBe(33480);

    // Reverse direction (D -> B) must return empty because stop_idx must increase
    const rev = store.findConnectingPatternTrips('torino-q1', ['D'], ['B'], 32700, 34500, new Set(['SVC']), 5);
    expect(rev).toEqual([]);

    const lazy = store.createLazyIndexView('torino-q1', url);
    expect(lazy).not.toBeNull();
    expect(lazy!.stops.size).toBe(4);
    expect(lazy!.routes.size).toBe(1);
    expect(Array.from(lazy!.routes.entries())[0]?.[1].shortName).toBe('M1');
    expect(Array.from(lazy!.routes)).toHaveLength(1);
    expect(Array.from(lazy!.routes.keys())).toEqual(['M1']);
    expect(Array.from(lazy!.routes.values())[0]?.longName).toBe('Fermi - Bengasi');
    expect(lazy!.trips.size).toBe(2);
    expect(Array.from(lazy!.trips.keys()).sort()).toEqual(['M1_T1', 'M1_T2']);
    expect(Array.from(lazy!.trips)).toHaveLength(2);
    expect(Array.from(lazy!.trips.values()).map((t) => t.routeId)).toEqual(['M1', 'M1']);
    expect(lazy!.metroStopIds).toBeInstanceOf(Set);
    expect(lazy!.hasMetroRoutes).toBe(false);

    const batch = store.getBatchTripStopTimes('torino-q1', new Set(['M1_T1', 'M1_T2']));
    expect(batch).not.toBeNull();
    expect(batch!.get('M1_T1')).toHaveLength(4);
    expect(batch!.get('M1_T2')).toHaveLength(4);

    // Batched time-windowed departures query returns joined trip+route metadata and excludes out-of-window trips
    const winHit = store.getWindowStopDepartures('torino-q1', new Set(['B', 'D']), 32_800, 33_200);
    expect(winHit).not.toBeNull();
    expect(winHit!.get('B')).toHaveLength(1);
    expect(winHit!.get('B')![0]).toMatchObject({
      stopId: 'B',
      tripId: 'M1_T1',
      sec: 32_880,
      routeId: 'M1',
      serviceId: 'SVC',
      shortName: 'M1',
      headsign: 'Bengasi',
    });
    expect(winHit!.get('D')).toHaveLength(0);

    const winBoth = store.getWindowStopDepartures('torino-q1', new Set(['B']), 32_800, 33_600);
    expect(winBoth!.get('B')!.map((r) => r.tripId).sort()).toEqual(['M1_T1', 'M1_T2']);

    store.closeAll();
  });

  it('coalesces concurrent planTrip calls (S5) and synthesizes Sharing+Transit (M2) and Park&Ride (M1)', async () => {
    const now = Date.now();
    const transitOpt: TripOption = {
      id: 'transit-0-M1',
      modeSummary: 'transit',
      title: 'M1 (Diretto)',
      subtitle: 'Porta Nuova → Lingotto',
      totalDurationSec: 1800,
      totalDistanceMeters: 5200,
      walkingDistanceMeters: 1500,
      transfers: 0,
      departureMs: now,
      arrivalMs: now + 1800 * 1000,
      estimatedCostEur: 1.9,
      co2Grams: 180,
      hasLiveData: true,
      tags: ['direct', 'live'],
      legs: [
        {
          mode: 'walk',
          fromName: 'Origine',
          toName: 'Porta Nuova',
          fromLat: 45.075,
          fromLon: 7.678,
          toLat: 45.062,
          toLon: 7.678,
          distanceMeters: 1450,
          durationSec: 1098,
          departureMs: now,
          arrivalMs: now + 1098 * 1000,
          shape: [[45.075, 7.678], [45.062, 7.678]],
        },
        {
          mode: 'transit',
          vehicleType: 'metro',
          line: 'M1',
          operator: 'GTT',
          source: 'torino-gtt',
          fromName: 'Porta Nuova',
          toName: 'Lingotto',
          fromLat: 45.062,
          fromLon: 7.678,
          toLat: 45.032,
          toLon: 7.663,
          distanceMeters: 3750,
          durationSec: 702,
          departureMs: now + 1098 * 1000,
          arrivalMs: now + 1800 * 1000,
          shape: [[45.062, 7.678], [45.032, 7.663]],
        },
      ],
    };

    const queryTransitItineraries = vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 25));
      return [transitOpt];
    });

    const planner = new TripPlannerService({
      store: new InMemorySpatialStore(),
      routeService: { queryTransitItineraries } as any,
      airportService: {} as any,
      fuelPriceService: { findNearestStation: () => undefined } as any,
      gbfsService: {
        getMicromobilityInBounds: async () => ({
          total: 1,
          systems: [],
          items: [
            {
              id: 'lime:s1',
              systemId: 'lime-to',
              operator: 'Lime',
              brandKey: 'lime',
              city: 'Torino',
              category: 'scooter',
              name: 'Lime #1',
              lat: 45.0745,
              lon: 7.6782,
              batteryPct: 82,
              rangeMeters: 20000,
              freeBikes: null,
              freeDocks: null,
              capacity: null,
            },
          ],
        }),
      } as any,
      parkingService: {
        getParkingsInBounds: () => ({
          total: 1,
          sources: {},
          parkings: [
            {
              id: 'pk-pn',
              source: 'torino-5t',
              name: 'Parcheggio Porta Nuova',
              city: 'Torino',
              lat: 45.0628,
              lon: 7.6775,
              freeSpots: 54,
              occupiedSpots: 146,
              totalSpots: 200,
              occupancyPct: 73,
              availability: 'ok',
            },
          ],
        }),
      } as any,
      allowRemoteOsrm: false,
    });

    const from = { lat: 45.075, lon: 7.678, name: 'Origine' };
    const to = { lat: 45.032, lon: 7.663, name: 'Lingotto' };
    const [p1, p2] = await Promise.all([
      planner.planTrip(from, to, { departureMs: now }),
      planner.planTrip(from, to, { departureMs: now, sort: 'cheapest' }),
    ]);

    // In-flight deduplication coalesced both concurrent calls into 1 transit search
    expect(queryTransitItineraries).toHaveBeenCalledTimes(1);
    expect(p1.options.some((o) => o.id.startsWith('sharing-transit-'))).toBe(true);
    expect(p1.options.some((o) => o.id.startsWith('park-ride-'))).toBe(true);
    expect(p2.appliedSort).toBe('cheapest');

    // Transit-only and train-only queries must NEVER synthesize or return Park & Ride / car legs
    const pTransit = await planner.planTrip(from, to, { departureMs: now, mode: 'transit' });
    expect(pTransit.options.length).toBeGreaterThan(0);
    expect(pTransit.options.some((o) => o.id.startsWith('park-ride-'))).toBe(false);
    expect(pTransit.options.some((o) => o.legs.some((l) => l.mode === 'car'))).toBe(false);
    expect(pTransit.options.some((o) => o.id.startsWith('sharing-transit-'))).toBe(false);

    const pTrain = await planner.planTrip(from, to, { departureMs: now, mode: 'train' });
    expect(pTrain.options.some((o) => o.legs.some((l) => l.mode === 'car'))).toBe(false);
  });

  it('flags truncated legacy v2 SQLite DBs as not ready until complete', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-heal-'));
    tmpDirs.push(dir);
    const store = new GtfsSqliteStore({ cacheDir: dir, enabled: true });

    const trips = new Map<string, CompactGtfsIndex['trips'] extends Map<string, infer V> ? V : never>();
    for (let i = 0; i < 500; i++) {
      trips.set(`T${i}`, { routeId: 'R1', headsign: 'Center', shapeId: '', directionId: 0, serviceId: 'SVC' });
    }
    const idx: CompactGtfsIndex = {
      routes: new Map([['R1', { shortName: '1', longName: 'Linea 1', routeType: 3 }]]),
      stops: new Map([
        ['S1', { name: 'Stop 1', lat: 45.06, lon: 7.67 }],
        ['S2', { name: 'Stop 2', lat: 45.07, lon: 7.68 }],
      ]),
      trips,
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['SVC', { days: [true, true, true, true, true, true, true], startDate: '20260101', endDate: '20261231' }],
      ]),
      createdAt: Date.now(),
    };
    const url = 'https://example.com/heal.zip';
    await store.saveCompactIndex('heal-feed', url, idx);

    const Database = (await import('better-sqlite3')).default;
    const keyDir = fs.readdirSync(dir).find((d) => d.startsWith('url_'))!;
    const dbPath = path.join(dir, keyDir, 'gtfs.sqlite');
    const raw = new Database(dbPath);
    raw.exec(`
      CREATE TABLE stop_times (trip_id TEXT NOT NULL, stop_id TEXT NOT NULL, seq INTEGER NOT NULL, arrival_sec INTEGER);
    `);
    const ins = raw.prepare('INSERT INTO stop_times VALUES (?, ?, ?, ?)');
    raw.transaction(() => {
      for (let i = 0; i < 100; i++) {
        ins.run(`T${i}`, 'S1', 1, 32400 + i * 60);
        ins.run(`T${i}`, 'S2', 2, 32700 + i * 60);
      }
    })();
    raw.close();

    store.compactV1FileToV2(dbPath);

    // Strip stopTimesComplete to simulate a legacy truncated v2 DB (100/500 trips = 20%)
    const raw2 = new Database(dbPath);
    raw2.exec("DELETE FROM meta WHERE key = 'stopTimesComplete';");
    raw2.close();
    store.closeAll();

    expect(store.getMeta('heal-feed')?.stopTimesReady).toBe(true);
    expect(store.getMeta('heal-feed')?.needsHeal).toBe(true);
    expect(store.getStopsArrivals('heal-feed', new Set(['S1']))?.get('S1')?.size).toBe(100);

    // Once marked complete (as fixed ensureStopTimesIndexed & compactV1FileToV2 do), needsHeal clears
    const raw3 = new Database(dbPath);
    raw3.exec("INSERT OR REPLACE INTO meta (key, value) VALUES ('stopTimesComplete', '1');");
    raw3.close();
    store.closeAll();

    expect(store.getMeta('heal-feed')?.stopTimesReady).toBe(true);
    expect(store.getMeta('heal-feed')?.needsHeal).toBe(false);
    const arrivals = store.getStopsArrivals('heal-feed', new Set(['S1']));
    expect(arrivals?.get('S1')?.size).toBe(100);
    store.closeAll();
  });

  it('includes highway toll estimate on car_park matching car-direct (>25 km)', async () => {
    const planner = new TripPlannerService({
      store: new InMemorySpatialStore(),
      routeService: { queryTransitItineraries: async () => [] } as any,
      airportService: {} as any,
      fuelPriceService: { findNearestStation: () => undefined } as any,
      gbfsService: { getMicromobilityInBounds: async () => ({ total: 0, systems: [], items: [] }) } as any,
      parkingService: {
        getParkingsInBounds: () => ({
          total: 1,
          sources: {},
          parkings: [
            {
              id: 'pk-bo',
              source: 'bologna-open',
              name: 'Parcheggio Autostazione',
              city: 'Bologna',
              lat: 44.5055,
              lon: 11.3455,
              freeSpots: 120,
              occupiedSpots: 80,
              totalSpots: 200,
              occupancyPct: 40,
              availability: 'ok',
            },
          ],
        }),
      } as any,
      allowRemoteOsrm: false,
    });

    // Milano Centrale -> Bologna Centrale (~180 km straight, >200 km road)
    const plan = await planner.planTrip(
      { lat: 45.4859, lon: 9.2043, name: 'Milano Centrale' },
      { lat: 44.5059, lon: 11.3417, name: 'Bologna Centrale' },
    );
    const car = plan.options.find((o) => o.id === 'car-direct');
    const carPark = plan.options.find((o) => o.modeSummary === 'car_park');
    expect(car).toBeDefined();
    expect(carPark).toBeDefined();
    expect(carPark!.estimatedCostEur).toBe(car!.estimatedCostEur);
    expect(carPark!.subtitle).toContain('Pedaggio ~');
  });

  it('reopens evicted SQLite handles transparently inside createLazyIndexView proxies', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gtfs-evict-'));
    tmpDirs.push(dir);
    const store = new GtfsSqliteStore({ cacheDir: dir, enabled: true, maxOpenDbs: 2 });

    const makeIdx = (label: string): CompactGtfsIndex => ({
      routes: new Map([[`R_${label}`, { shortName: label, longName: `Line ${label}`, routeType: 3 }]]),
      stops: new Map([[`S_${label}`, { name: `Stop ${label}`, lat: 45.06, lon: 7.67 }]]),
      trips: new Map([[`T_${label}`, { routeId: `R_${label}`, headsign: 'Center', shapeId: '', directionId: 0, serviceId: 'SVC' }]]),
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([['SVC', { days: [true, true, true, true, true, true, true], startDate: '20260101', endDate: '20261231' }]]),
      createdAt: Date.now(),
    });

    await store.saveCompactIndex('f1', 'https://example.com/f1.zip', makeIdx('1'));
    await store.saveCompactIndex('f2', 'https://example.com/f2.zip', makeIdx('2'));
    await store.saveCompactIndex('f3', 'https://example.com/f3.zip', makeIdx('3'));

    const lazy1 = store.createLazyIndexView('f1', 'https://example.com/f1.zip')!;
    // Opening f2 and f3 forces f1 to be evicted & closed (maxOpenDbs = 2)
    store.createLazyIndexView('f2', 'https://example.com/f2.zip');
    store.createLazyIndexView('f3', 'https://example.com/f3.zip');

    // lazy1 proxies must transparently reopen f1 instead of throwing "database connection is not open"
    expect(lazy1.trips.get('T_1')?.routeId).toBe('R_1');
    expect(lazy1.routes.get('R_1')?.shortName).toBe('1');
    expect(lazy1.stops.get('S_1')?.name).toBe('Stop 1');
    expect(Array.from(lazy1.routes)).toHaveLength(1);
    expect(Array.from(lazy1.trips)).toHaveLength(1);
    store.closeAll();
  });

  it('falls back cleanly for expired calendars, calendar_dates-only feeds, and holidays', () => {
    // 1. Exact match inside calendar range
    const calIdx: CompactGtfsIndex = {
      routes: new Map(),
      stops: new Map(),
      trips: new Map(),
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['SUMMER_MON', { days: [true, false, false, false, false, false, false], startDate: '20260701', endDate: '20260831' }],
        ['WINTER_MON', { days: [true, false, false, false, false, false, false], startDate: '20260901', endDate: '20261231' }],
        ['WINTER_SUN', { days: [false, false, false, false, false, false, true], startDate: '20260901', endDate: '20261231' }],
      ]),
      calendarDates: new Map([
        ['WINTER_MON', [{ date: '20261225', exceptionType: 2 }]],
      ]),
      createdAt: Date.now(),
    };
    const exactMon = getActiveServiceIdsWithFallback(calIdx, '20261221', 0);
    expect(exactMon ? Array.from(exactMon) : []).toEqual(['WINTER_MON']);

    // 2. Expired calendar.txt (2027-02-15 is Monday, past 2026-12-31) picks latest range band only
    const expiredMon = getActiveServiceIdsWithFallback(calIdx, '20270215', 0);
    expect(expiredMon ? Array.from(expiredMon) : []).toEqual(['WINTER_MON']);

    // 3. Holiday (2026-12-25 Christmas) with weekday excluded falls back to Sunday/festivo schedule
    const holidayIdx: CompactGtfsIndex = {
      ...calIdx,
      calendar: new Map([
        ['WINTER_MON', { days: [true, true, true, true, true, false, false], startDate: '20260901', endDate: '20261231' }],
        ['WINTER_SUN', { days: [false, false, false, false, false, false, true], startDate: '20260901', endDate: '20261231' }],
      ]),
      calendarDates: new Map([
        ['WINTER_MON', [{ date: '20261225', exceptionType: 2 }]],
      ]),
    };
    const christmas = getActiveServiceIdsWithFallback(holidayIdx, '20261225', 4);
    expect(christmas ? Array.from(christmas) : []).toEqual(['WINTER_SUN']);

    // 4. calendar_dates.txt-only feed queried past last date returns nearest matching weekday
    const datesOnlyIdx: CompactGtfsIndex = {
      routes: new Map(),
      stops: new Map(),
      trips: new Map(),
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendarDates: new Map([
        ['SVC_MON_OLD', [{ date: '20261228', exceptionType: 1 }]], // Monday
        ['SVC_MON_NEW', [{ date: '20270111', exceptionType: 1 }]], // Monday (closer to 20270215)
        ['SVC_SUN', [{ date: '20270110', exceptionType: 1 }]],     // Sunday
      ]),
      createdAt: Date.now(),
    };
    const pastDatesOnly = getActiveServiceIdsWithFallback(datesOnlyIdx, '20270215', 0);
    expect(pastDatesOnly ? Array.from(pastDatesOnly) : []).toEqual(['SVC_MON_NEW']);
  });

  it('returns expired sub-schedule services without overriding active holiday suspensions', () => {
    const mixedIdx: CompactGtfsIndex = {
      routes: new Map(),
      stops: new Map(),
      trips: new Map(),
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendar: new Map([
        ['EXTRA_E', { days: [true, true, true, true, true, false, false], startDate: '20261221', endDate: '20271231' }],
        ['718087U', { days: [true, true, true, true, true, false, false], startDate: '20261221', endDate: '20270129' }],
        ['718088U', { days: [false, false, false, false, false, false, true], startDate: '20261227', endDate: '20270131' }],
      ]),
      calendarDates: new Map([
        ['718087U', [{ date: '20261225', exceptionType: 2 }]],
      ]),
      createdAt: Date.now(),
    };

    // 2027-02-15 (Mon): 718087U expired on 2027-01-29 while EXTRA_E is still active
    const expiredFeb = getExpiredSubscheduleServiceIds(mixedIdx, '20270215', 0);
    expect(expiredFeb ? Array.from(expiredFeb) : []).toEqual(['718087U']);

    // 2026-12-25 (Christmas): 718087U is within active range (endDate >= 20261225), must NOT override suspension
    const christmas = getExpiredSubscheduleServiceIds(mixedIdx, '20261225', 4);
    expect(christmas).toBeNull();

    // calendar_dates-only mixed feed (e.g. ATM Milan: metro runs to 2027-01-04, urban tram/bus ended 2026-12-27)
    const datesMixedIdx: CompactGtfsIndex = {
      routes: new Map(),
      stops: new Map(),
      trips: new Map(),
      routeFallbackTrips: new Map(),
      shapes: new Map(),
      agencyTimezone: 'Europe/Rome',
      calendarDates: new Map([
        ['M2_ACTIVE', [{ date: '20261230', exceptionType: 1 }, { date: '20270104', exceptionType: 1 }]],
        ['T9_EXPIRED_WED', [{ date: '20261223', exceptionType: 1 }]], // Wed 2026-12-23
        ['T9_EXPIRED_SUN', [{ date: '20261227', exceptionType: 1 }]], // Sun 2026-12-27
        ['HOLIDAY_SUSPENDED', [{ date: '20261223', exceptionType: 1 }, { date: '20261231', exceptionType: 1 }]], // not expired
      ]),
      createdAt: Date.now(),
    };
    const expiredAtm = getExpiredSubscheduleServiceIds(datesMixedIdx, '20261230', 2); // Wed 2026-12-30
    expect(expiredAtm ? Array.from(expiredAtm) : []).toEqual(['T9_EXPIRED_WED']);
  });

  it('promotes regional rail & coach diversity and penalizes excessive walks in recommendations', () => {
    const now = Date.now();
    const mk = (
      id: string,
      opts: Partial<TripOption> & { line: string; vType: 'train' | 'bus'; source: string; operator: string },
    ): TripOption => ({
      id,
      modeSummary: opts.vType === 'train' ? 'train' : 'transit',
      title: opts.line,
      subtitle: 'Torino → Milano',
      totalDurationSec: opts.totalDurationSec ?? 3600,
      totalDistanceMeters: opts.totalDistanceMeters ?? 140_000,
      walkingDistanceMeters: opts.walkingDistanceMeters ?? 500,
      transfers: opts.transfers ?? 0,
      departureMs: opts.departureMs ?? now + 600_000,
      arrivalMs: (opts.departureMs ?? now + 600_000) + (opts.totalDurationSec ?? 3600) * 1000,
      estimatedCostEur: opts.estimatedCostEur ?? 25,
      co2Grams: 3500,
      hasLiveData: false,
      tags: ['direct'],
      legs: [
        {
          mode: 'transit',
          vehicleType: opts.vType,
          line: opts.line,
          operator: opts.operator,
          source: opts.source,
          fromName: 'Torino',
          toName: 'Milano',
          fromLat: 45.06,
          fromLon: 7.67,
          toLat: 45.48,
          toLon: 9.2,
          distanceMeters: 140_000,
          durationSec: opts.totalDurationSec ?? 3600,
          shape: [[45.06, 7.67], [45.48, 9.2]],
        },
      ],
    });

    const { options, recommendedOptionId } = enrichTripOptions([
      mk('fr-1', { line: 'FR 9587', vType: 'train', source: 'italia-trenitalia', operator: 'Trenitalia', totalDurationSec: 3600, departureMs: now + 600_000, estimatedCostEur: 25 }),
      mk('fr-2', { line: 'FR 9589', vType: 'train', source: 'italia-trenitalia', operator: 'Trenitalia', totalDurationSec: 3600, departureMs: now + 900_000, estimatedCostEur: 25 }),
      mk('fr-3', { line: 'FR 9591', vType: 'train', source: 'italia-trenitalia', operator: 'Trenitalia', totalDurationSec: 3600, departureMs: now + 1200_000, estimatedCostEur: 25 }),
      mk('long-walk', { line: 'FR 9500', vType: 'train', source: 'italia-trenitalia', operator: 'Trenitalia', totalDurationSec: 3300, walkingDistanceMeters: 7800, departureMs: now + 300_000 }),
      mk('rv-1', { line: 'RV 2021', vType: 'train', source: 'italia-trenitalia', operator: 'Trenitalia', totalDurationSec: 6900, departureMs: now + 1800_000, estimatedCostEur: 12.9 }),
      mk('flix-1', { line: 'N405', vType: 'bus', source: 'europa-flixbus', operator: 'FlixBus', totalDurationSec: 7200, departureMs: now + 2400_000, estimatedCostEur: 9.5 }),
    ]);

    // Excessive 7.8 km walk must NEVER win recommendedOptionId over practical FR
    expect(recommendedOptionId).toBe('fr-1');

    const ranked = rankAndFilterTripOptions(options, 'recommended', 'all', recommendedOptionId);
    // Top 3 intercity cards immediately surface HS rail + Regionale + Coach!
    const top3Ids = ranked.slice(0, 3).map((o) => o.id);
    expect(top3Ids).toContain('fr-1');
    expect(top3Ids).toContain('rv-1');
    expect(top3Ids).toContain('flix-1');
  });
});
