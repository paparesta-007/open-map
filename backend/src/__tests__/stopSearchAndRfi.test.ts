import { describe, expect, it } from 'vitest';
import { loadAllFeedDefinitions } from '../config/transitFeeds.js';
import { RfiStationService, RFI_DEMO_STATION_IDS } from '../services/rfiStationService.js';
import { RouteService } from '../services/routeService.js';
import { InMemorySpatialStore } from '../store/spatialStore.js';

describe('stop search quality, RFI demo prewarm, and new open GTFS-RT feeds', () => {
  it('matches Italian address-prefixed and partial multi-token stop queries and Linea N route queries', async () => {
    const store = new InMemorySpatialStore();
    const feedCfg = {
      id: 'test-gtt',
      operator: 'GTT Torino',
      city: 'Torino',
      country: 'IT',
      providerType: 'gtfs-rt' as const,
      url: 'https://example.com/vp.pb',
      defaultType: 'bus' as const,
      coverageBbox: { minLat: 44.9, maxLat: 45.2, minLon: 7.5, maxLon: 7.8 },
    };
    const svc = new RouteService(store, [feedCfg]);
    (svc as any).sqliteStore = { enabled: false };
    (svc as any).staticCache.set('test-gtt', {
      fetchedAt: Date.now(),
      stops: new Map([
        ['821', { name: 'Fermata 1742 - STAMPALIA', code: '1742', lat: 45.107, lon: 7.674 }],
        ['7068', { name: 'TORINO - Via Lanzo / Via Sparone E', code: '7068', lat: 45.109, lon: 7.661 }],
        ['100', { name: 'Fermata 100 - PORTA NUOVA', code: '100', lat: 45.062, lon: 7.678 }],
      ]),
      routes: new Map([
        ['9U', { shortName: '9', longName: 'Piazza Stampalia - Corso Massimo', routeType: 0 }],
      ]),
      trips: new Map(),
      stopTimesByStop: new Map(),
      shapes: new Map(),
      routeDirections: new Map(),
      routeFallbackTrips: new Map(),
    });

    const stampali = await svc.searchStops('piazza stampali', 45.0703, 7.6869, 8);
    expect(stampali.some((s) => s.stopName.includes('STAMPALIA'))).toBe(true);

    const lanzo = await svc.searchStops('barriera lanzo', 45.0703, 7.6869, 8);
    expect(lanzo.some((s) => s.stopName.includes('Via Lanzo'))).toBe(true);

    const route9 = await svc.searchRoutes('Linea 9', 45.0703, 7.6869, 5);
    expect(route9.some((r) => r.line === '9' && r.feedId === 'test-gtt')).toBe(true);
  });

  it('never duplicates stops or mislabels bus stops as metro from redundant overlay feeds', async () => {
    const store = new InMemorySpatialStore();
    const baseFeed = {
      id: 'torino-gtt',
      operator: 'GTT Torino',
      city: 'Torino',
      country: 'IT',
      providerType: 'gtfs-rt' as const,
      url: 'https://example.com/vp.pb',
      defaultType: 'bus' as const,
      coverageBbox: { minLat: 44.85, maxLat: 45.28, minLon: 7.42, maxLon: 7.95 },
    };
    const overlayFeed = {
      id: 'torino-metro',
      operator: 'GTT Metro Torino (Stimato)',
      city: 'Torino',
      country: 'IT',
      providerType: 'gtfs-schedule' as const,
      url: 'https://example.com/gtt.zip',
      defaultType: 'metro' as const,
      schedule: { mode: 'metro-only' as const, overlayFeedId: 'torino-gtt' },
    };
    const svc = new RouteService(store, [baseFeed, overlayFeed]);
    (svc as any).sqliteStore = { enabled: false };
    const sharedStops = new Map([
      ['804', { name: 'Fermata 1726 - MARTINETTO', code: '1726', lat: 45.084, lon: 7.656 }],
      ['3627', { name: 'METRO BERNINI', code: '3627', lat: 45.076, lon: 7.659 }],
    ]);
    const idx = {
      fetchedAt: Date.now(),
      stops: sharedStops,
      routes: new Map(),
      trips: new Map(),
      stopTimesByStop: new Map(),
      shapes: new Map(),
      routeDirections: new Map(),
      routeFallbackTrips: new Map(),
      metroStopIds: new Set(['3627']),
    };
    (svc as any).staticCache.set('torino-gtt', idx);
    (svc as any).staticCache.set('torino-metro', idx);

    const res = await svc.searchStops('martinett', 45.0703, 7.6869, 10);
    expect(res.length).toBe(1);
    expect(res[0].feedId).toBe('torino-gtt');
    expect(res[0].vehicleType).toBe('bus');

    const metroRes = await svc.searchStops('bernini', 45.0703, 7.6869, 10);
    expect(metroRes.length).toBe(1);
    expect(metroRes[0].feedId).toBe('torino-gtt');
    expect(metroRes[0].vehicleType).toBe('metro');
  });

  it('serves warm RFI demo boards instantaneously without blocking on pending stations', () => {
    const svc = new RfiStationService();
    const now = Date.now();
    (svc as any).demoRefreshRunning = true; // prevent network trigger during unit test
    (svc as any).boardCache.set('1728:0', {
      placeId: 1728,
      stationName: 'MILANO CENTRALE',
      arrivals: false,
      updatedAt: '01/01/2026 10:00:00',
      fetchedAt: now,
      avvisi: [],
      count: 1,
      trains: [],
    });

    const t0 = Date.now();
    const res = svc.getWarmDemoBoards(RFI_DEMO_STATION_IDS);
    const elapsed = Date.now() - t0;

    expect(elapsed).toBeLessThan(20);
    expect(res.boards[1728]?.stationName).toBe('MILANO CENTRALE');
    expect(res.pendingIds).toContain(2876);
    expect(res.pendingIds).not.toContain(1728);
  });

  it('removes foreign feeds and loads the 7 new Italian GTFS-RT live feeds plus upgraded Trenord', () => {
    const defs = loadAllFeedDefinitions({ includeDisabled: true });

    const removedForeignIds = [
      'fr-nice-lignes-dazur',
      'fr-bordeaux-tbm',
      'fr-montpellier-tam',
      'pl-krakow-mpk',
      'pl-krakow-tram',
      'pl-poznan-ztm',
      'no-entur-atb',
      'no-entur-kolumbus',
      'fi-tampere-nysse',
      'fi-turku-foli',
      'us-philly-septa',
      'us-seattle-kcm',
      'us-denver-rtd',
      'us-minneapolis-mt',
    ];
    for (const id of removedForeignIds) {
      expect(defs.find((d) => d.id === id), `foreign feed ${id} should be removed`).toBeUndefined();
    }

    const italianLiveIds = [
      'lombardia-trenord',
      'piemonte-bip',
      'puglia-foggia',
      'puglia-kyma',
      'sicilia-sais',
      'sicilia-cosmo',
      'lombardia-starmobility',
      'veneto-dolomitibus',
    ];
    for (const id of italianLiveIds) {
      const def = defs.find((d) => d.id === id);
      expect(def, `missing Italian feed ${id}`).toBeDefined();
      expect(def!.country).toBe('IT');
      expect(def!.providerType).toBe('gtfs-rt');
      expect(def!.url).toMatch(/^https:\/\//);
      expect(def!.tripUpdatesUrl).toMatch(/^https:\/\//);
      expect(def!.staticGtfsUrl).toMatch(/^https:\/\//);
      expect(def!.coverageBbox).toBeDefined();
    }
  });
});
