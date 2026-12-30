import { promisify } from 'node:util';
import zlib from 'node:zlib';
import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';

const gzipAsync = promisify(zlib.gzip);
const brotliAsync = promisify(zlib.brotliCompress);
import { DEFAULT_TRANSIT_FEEDS, type TransitFeedConfig } from './config/transitFeeds.js';
import type { FlightEnrichmentService } from './services/flightEnrichmentService.js';
import { AirportService } from './services/airportService.js';
import { FuelPriceService } from './services/fuelPriceService.js';
import { EverydayService } from './services/everydayService.js';
import { GbfsService } from './services/gbfsService.js';
import { GeocodingService } from './services/geocodingService.js';
import { ParkingService } from './services/parkingService.js';
import { RouteService } from './services/routeService.js';
import { RfiStationService } from './services/rfiStationService.js';
import { ViaggiatrenoService } from './services/viaggiatrenoService.js';
import { TripPlannerService } from './services/tripPlannerService.js';
import { WebcamService } from './services/webcamService.js';
import type { EverydayEssentialsSubfilter, EverydayLayerKey } from './types.js';
import { InMemorySpatialStore } from './store/spatialStore.js';
import { ClientGateway } from './ws/clientGateway.js';

export interface AppContext {
  fastify: FastifyInstance;
  store: InMemorySpatialStore;
  gateway: ClientGateway;
  routeService: RouteService;
  airportService: AirportService;
  fuelPriceService: FuelPriceService;
  gbfsService: GbfsService;
  parkingService: ParkingService;
  webcamService: WebcamService;
  geocodingService: GeocodingService;
  tripPlannerService: TripPlannerService;
  everydayService: EverydayService;
}

export async function createServerApp(options?: {
  corsOrigin?: string;
  ttlMs?: number;
  broadcastIntervalMs?: number;
  feeds?: TransitFeedConfig[];
  flightEnrichment?: FlightEnrichmentService;
  fuelPriceService?: FuelPriceService;
  gbfsService?: GbfsService;
  parkingService?: ParkingService;
  webcamService?: WebcamService;
  geocodingService?: GeocodingService;
  tripPlannerService?: TripPlannerService;
  everydayService?: EverydayService;
}): Promise<AppContext> {
  const fastify = Fastify({ logger: false, routerOptions: { maxParamLength: 512 } });
  const corsOrigin = options?.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173';

  await fastify.register(cors, {
    origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((s) => s.trim()),
  });

  const parseFiniteNumber = (raw: string | undefined): number => {
    if (raw === undefined) return NaN;
    const trimmed = raw.trim();
    if (!trimmed) return NaN;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : NaN;
  };

  const safeDecodeParam = (raw: string): string => {
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  };

  const appendVary = (reply: any, value: string): void => {
    const existing = reply.getHeader('vary');
    if (!existing) {
      reply.header('vary', value);
      return;
    }
    const list = String(existing)
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!list.some((s) => s.toLowerCase() === value.toLowerCase())) {
      list.push(value);
      reply.header('vary', list.join(', '));
    }
  };

  // Production VM HTTP optimization: Brotli/gzip compression for JSON/text >= 1 KB + SWR Cache-Control for Cloudflare Edge Cache
  fastify.addHook('onSend', async (request, reply, payload) => {
    const urlPath = request.url.split('?')[0];
    if (request.method === 'GET' && reply.statusCode === 200 && !reply.getHeader('cache-control')) {
      if (
        urlPath === '/api/stops/bbox' ||
        urlPath === '/api/airports/bbox' ||
        urlPath === '/api/lines/shape' ||
        urlPath === '/api/lines/area' ||
        urlPath === '/api/lines/timetable'
      ) {
        reply.header('cache-control', 'public, max-age=300, stale-while-revalidate=3600');
      } else if (
        urlPath === '/api/search' ||
        urlPath === '/api/parkings/bbox' ||
        urlPath === '/api/fuel/bbox' ||
        urlPath === '/api/micromobility/bbox' ||
        urlPath === '/api/everyday/bbox' ||
        urlPath === '/api/webcams/bbox'
      ) {
        reply.header('cache-control', 'public, max-age=60, stale-while-revalidate=300');
      } else if (
        urlPath === '/api/trips/status' ||
        /^\/api\/vehicles\/[^/]+\/route$/.test(urlPath) ||
        /^\/api\/stops\/[^/]+\/arrivals$/.test(urlPath) ||
        /^\/api\/airports\/[^/]+\/board$/.test(urlPath)
      ) {
        reply.header('cache-control', 'public, max-age=10, stale-while-revalidate=30');
      }
    }

    if (process.env.DISABLE_APP_COMPRESSION === 'true') return payload;

    const acceptEncoding = String(request.headers['accept-encoding'] || '');
    const wantsBrotli = acceptEncoding.includes('br');
    const wantsGzip = acceptEncoding.includes('gzip');
    if ((!wantsBrotli && !wantsGzip) || reply.getHeader('content-encoding')) {
      return payload;
    }

    const contentType = String(reply.getHeader('content-type') || '');
    const isCompressible =
      contentType.includes('application/json') ||
      contentType.includes('text/') ||
      contentType === '';
    if (!isCompressible) return payload;

    const rawBuf =
      typeof payload === 'string'
        ? Buffer.from(payload, 'utf8')
        : Buffer.isBuffer(payload)
          ? payload
          : null;
    if (!rawBuf || rawBuf.length < 1024) return payload;

    if (wantsBrotli) {
      const compressed = await brotliAsync(rawBuf, {
        params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 },
      });
      reply.header('content-encoding', 'br');
      appendVary(reply, 'Accept-Encoding');
      reply.removeHeader('content-length');
      return compressed;
    }

    const compressed = await gzipAsync(rawBuf, { level: 6 });
    reply.header('content-encoding', 'gzip');
    appendVary(reply, 'Accept-Encoding');
    reply.removeHeader('content-length');
    return compressed;
  });

  const store = new InMemorySpatialStore(options?.ttlMs ?? 120_000);
  const gateway = new ClientGateway(fastify.server, store, options?.broadcastIntervalMs ?? 2_000);

  // Reusable bounded LRU + TTL + in-flight request coalescing helper to prevent cold-miss stampedes
  function createCoalescedTtlCache<T>(ttlMs: number, maxEntries: number) {
    const cache = new Map<string, { value: T; expiresAt: number }>();
    const inFlight = new Map<string, Promise<T>>();
    return async (key: string, loader: () => Promise<T>): Promise<T> => {
      if (ttlMs > 0) {
        const hit = cache.get(key);
        if (hit && hit.expiresAt > Date.now()) {
          cache.delete(key);
          cache.set(key, hit);
          return hit.value;
        }
        if (hit) cache.delete(key);
      }
      const pending = inFlight.get(key);
      if (pending) return pending;
      const promise = loader()
        .then((value) => {
          if (ttlMs > 0) {
            while (cache.size >= maxEntries) {
              const oldest = cache.keys().next().value;
              if (oldest === undefined) break;
              cache.delete(oldest);
            }
            cache.set(key, { value, expiresAt: Date.now() + ttlMs });
          }
          return value;
        })
        .finally(() => {
          inFlight.delete(key);
        });
      inFlight.set(key, promise);
      return promise;
    };
  }
  const linesAreaCache = createCoalescedTtlCache<Awaited<ReturnType<RouteService['getLinesInBounds']>>>(300_000, 64);
  const searchCache = createCoalescedTtlCache<{
    query: string;
    stops: Awaited<ReturnType<RouteService['searchStops']>>;
    routes: Awaited<ReturnType<RouteService['searchRoutes']>>;
    vehicles: ReturnType<GeocodingService['searchLiveVehicles']>;
    airports: ReturnType<AirportService['searchAirports']>;
    parkings: ReturnType<ParkingService['searchParkings']>;
    fuelStations: ReturnType<FuelPriceService['searchStations']>;
    micromobility: ReturnType<GbfsService['searchItems']>;
    webcams: ReturnType<WebcamService['searchWebcams']>;
    places: Awaited<ReturnType<GeocodingService['searchPlaces']>>;
  }>(60_000, 128);
  const planInFlight = createCoalescedTtlCache<Awaited<ReturnType<TripPlannerService['planTrip']>>>(0, 1);
  const { FlightEnrichmentService: FlightEnrichCls } = await import(
    './services/flightEnrichmentService.js'
  );
  const flightEnrichment = options?.flightEnrichment ?? new FlightEnrichCls();
  const routeService = new RouteService(store, options?.feeds ?? DEFAULT_TRANSIT_FEEDS, {
    flightEnrichment,
  });
  const airportService = new AirportService(store, flightEnrichment);
  const fuelPriceService = options?.fuelPriceService ?? new FuelPriceService();
  const gbfsService = options?.gbfsService ?? new GbfsService();
  const parkingService = options?.parkingService ?? new ParkingService();
  const webcamService = options?.webcamService ?? new WebcamService();
  const geocodingService = options?.geocodingService ?? new GeocodingService();
  const everydayService = options?.everydayService ?? new EverydayService();
  const rfiStationService = new RfiStationService();
  if (!process.env.VITEST && process.env.NODE_ENV !== 'test') {
    rfiStationService.startDemoPrewarm();
  }
  fastify.addHook('onClose', async () => {
    rfiStationService.stopDemoPrewarm();
  });
  const viaggiatrenoService = new ViaggiatrenoService();
  const tripPlannerService =
    options?.tripPlannerService ??
    new TripPlannerService({
      store,
      routeService,
      airportService,
      fuelPriceService,
      gbfsService,
      parkingService,
    });

  fastify.get('/health', async () => {
    const mem = process.memoryUsage();
    return {
      status: 'ok',
      uptimeSec: Math.round(process.uptime()),
      clients: gateway.getClientCount(),
      memoryMb: {
        rss: Math.round(mem.rss / 1048576),
        heapUsed: Math.round(mem.heapUsed / 1048576),
      },
      stats: store.getStats(),
      caches: routeService.getCacheSizes(),
    };
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string; limit?: string };
  }>('/api/vehicles/bbox', async (req, reply) => {
    const minLat = parseFiniteNumber(req.query.minLat);
    const maxLat = parseFiniteNumber(req.query.maxLat);
    const minLon = parseFiniteNumber(req.query.minLon);
    const maxLon = parseFiniteNumber(req.query.maxLon);
    if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) {
      return reply.code(400).send({ error: 'Bounding box non valido' });
    }
    const rawLimit = Number(req.query.limit ?? 180);
    const limit = Number.isFinite(rawLimit) ? Math.min(300, Math.max(1, Math.round(rawLimit))) : 180;
    const vehicles = store.queryBBox(
      { minLat, maxLat, minLon, maxLon },
      ['train', 'metro', 'tram', 'bus', 'ship'],
      limit,
    );
    reply.header('Cache-Control', 'public, max-age=3');
    return { vehicles };
  });

  fastify.get<{ Params: { id: string } }>('/api/vehicles/:id', async (req, reply) => {
    const decodedId = safeDecodeParam(req.params.id);
    if (decodedId.startsWith('trip:')) {
      const rest = decodedId.slice(5);
      const colonIdx = rest.indexOf(':');
      if (colonIdx > 0) {
        const res = await routeService.getTripStatus(rest.slice(0, colonIdx), rest.slice(colonIdx + 1));
        if (res) return { vehicle: res.vehicle, route: res.route };
      }
      return reply.code(404).send({ error: 'Corsa non trovata' });
    }
    const vehicle = store.get(decodedId);
    if (!vehicle) {
      return reply.code(404).send({ error: 'Veicolo non trovato o scaduto' });
    }
    return { vehicle };
  });

  fastify.get<{
    Querystring: {
      feedId?: string;
      tripId?: string;
      stopId?: string;
      line?: string;
      destination?: string;
      scheduledTimeMs?: string;
      realTimeMs?: string;
      delaySec?: string;
      isCancelled?: string;
      isPassed?: string;
      platformLabel?: string;
    };
  }>('/api/trips/status', async (req, reply) => {
    const feedId = req.query.feedId?.trim() ?? '';
    const tripId = req.query.tripId?.trim() ?? '';
    if (!feedId || !tripId) {
      return reply.code(400).send({ error: 'feedId e tripId richiesti' });
    }
    const schedMs = req.query.scheduledTimeMs !== undefined ? Number(req.query.scheduledTimeMs) : undefined;
    const rtMs = req.query.realTimeMs !== undefined ? Number(req.query.realTimeMs) : undefined;
    const dSec = req.query.delaySec !== undefined ? Number(req.query.delaySec) : undefined;
    const res = await routeService.getTripStatus(feedId, tripId, {
      stopId: req.query.stopId?.trim() || undefined,
      line: req.query.line?.trim() || undefined,
      destination: req.query.destination?.trim() || undefined,
      scheduledTimeMs: Number.isFinite(schedMs) ? schedMs : undefined,
      realTimeMs: Number.isFinite(rtMs) ? rtMs : undefined,
      delaySec: Number.isFinite(dSec) ? dSec : undefined,
      isCancelled: req.query.isCancelled === 'true' || req.query.isCancelled === '1',
      isPassed: req.query.isPassed === 'true' || req.query.isPassed === '1',
      platformLabel: req.query.platformLabel?.trim() || undefined,
    });
    if (!res) {
      return reply.code(404).send({ error: 'Corsa non trovata' });
    }
    return res;
  });

  fastify.get<{ Params: { id: string } }>('/api/vehicles/:id/route', async (req, reply) => {
    const decodedId = safeDecodeParam(req.params.id);
    const details = await routeService.getVehicleRoute(decodedId);
    if (!details) {
      return reply.code(404).send({ error: 'Veicolo non trovato o scaduto' });
    }
    if (details.allStops.length === 0 && details.source !== 'trail') {
      reply.header('cache-control', 'no-store');
    } else if (details.allStops.length === 0 && details.shape.length === 0) {
      reply.header('cache-control', 'no-store');
    }
    return details;
  });

  fastify.get<{
    Querystring: {
      minLat?: string;
      maxLat?: string;
      minLon?: string;
      maxLon?: string;
      onlyTrainStations?: string;
    };
  }>('/api/stops/bbox', async (req, reply) => {
    const minLat = Number(req.query.minLat);
    const maxLat = Number(req.query.maxLat);
    const minLon = Number(req.query.minLon);
    const maxLon = Number(req.query.maxLon);
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    ) {
      return { stops: [], partial: false, truncated: false };
    }
    const onlyTrainStations =
      req.query.onlyTrainStations === 'true' || req.query.onlyTrainStations === '1';
    const result = await routeService.getStopsInBoundsDetailed(
      { minLat, maxLat, minLon, maxLon },
      onlyTrainStations ? 280 : 1200,
      { onlyTrainStations },
    );
    if (result.partial) {
      reply.header('cache-control', 'no-store');
    }
    return { stops: result.stops, partial: result.partial, truncated: result.truncated };
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string };
  }>('/api/prewarm', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return { ok: false };
    }
    routeService.prewarmViewport(lat, lon);
    return { ok: true };
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string; radius?: string; name?: string; preferType?: string };
  }>('/api/stops/nearby', async (req, reply) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const radius = req.query.radius !== undefined ? Number(req.query.radius) : 55;
    const rawPrefer = req.query.preferType?.trim();
    const preferType =
      rawPrefer === 'train' ||
      rawPrefer === 'metro' ||
      rawPrefer === 'tram' ||
      rawPrefer === 'bus' ||
      rawPrefer === 'ship' ||
      rawPrefer === 'aircraft'
        ? rawPrefer
        : undefined;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return reply.code(400).send({ error: 'Coordinate non valide' });
    }
    const stop = await routeService.findNearbyStop(
      lat,
      lon,
      Number.isFinite(radius) ? Math.min(850, Math.max(10, radius)) : 55,
      {
        name: req.query.name?.trim() || undefined,
        preferType,
      },
    );
    if (!stop) {
      return reply.code(404).send({ error: 'Nessuna fermata nelle vicinanze' });
    }
    return stop;
  });

  fastify.get<{
    Querystring: { q?: string; lat?: string; lon?: string; limit?: string };
  }>('/api/stops/search', async (req) => {
    const q = req.query.q ?? '';
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    const refLat = Number.isFinite(lat) ? lat : undefined;
    const refLon = Number.isFinite(lon) ? lon : undefined;
    const rawLim = Number(req.query.limit);
    const limit = Number.isFinite(rawLim) ? Math.min(15, Math.max(1, Math.round(rawLim))) : 10;
    const stops = await routeService.searchStops(q, refLat, refLon, limit);

    if (stops.length < 4 && q.trim().length >= 3 && refLat !== undefined && refLon !== undefined) {
      try {
        const places = await Promise.race([
          geocodingService.searchPlaces(q, refLat, refLon, 2, { allowRemote: true }),
          new Promise<Awaited<ReturnType<typeof geocodingService.searchPlaces>>>((resolve) =>
            setTimeout(() => resolve([]), 550),
          ),
        ]);
        const localPlace = places.find(
          (p) =>
            Number.isFinite(p.lat) &&
            Number.isFinite(p.lon) &&
            Math.hypot(p.lat - refLat, p.lon - refLon) < 0.25,
        );
        if (localPlace) {
          const nearby = await routeService.getStopsInBounds({
            minLat: localPlace.lat - 0.0045,
            maxLat: localPlace.lat + 0.0045,
            minLon: localPlace.lon - 0.006,
            maxLon: localPlace.lon + 0.006,
          });
          nearby.sort(
            (a, b) =>
              Math.hypot(a.lat - localPlace.lat, a.lon - localPlace.lon) -
              Math.hypot(b.lat - localPlace.lat, b.lon - localPlace.lon),
          );
          const seenKeys = new Set(stops.map((s) => `${s.feedId}:${s.stopId}`));
          const seenNames = new Set(stops.map((s) => s.stopName.trim().toLowerCase()));
          const maxExtra = Math.max(4, limit - stops.length);
          let added = 0;
          for (const st of nearby) {
            const k = `${st.feedId}:${st.stopId}`;
            const nk = (st.stopName || '').trim().toLowerCase();
            if (seenKeys.has(k) || (nk && seenNames.has(nk))) continue;
            seenKeys.add(k);
            if (nk) seenNames.add(nk);
            stops.push(st);
            added++;
            if (added >= maxExtra || stops.length >= limit) break;
          }
        }
      } catch {
        // Ignore geocoding fallback failures
      }
    }

    return { stops };
  });

  fastify.get<{
    Querystring: { feedId?: string; line?: string };
  }>('/api/lines/shape', async (req) => {
    const feedId = req.query.feedId ?? '';
    const line = req.query.line ?? '';
    if (!feedId || !line) return { shape: [], shapes: [] };
    const shapes = await routeService.getLineShapes(feedId, line);
    const longest =
      shapes.length > 0
        ? shapes.reduce((a, b) => (b.shape.length > a.shape.length ? b : a)).shape
        : [];
    return { shape: longest, shapes };
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string; limit?: string };
  }>('/api/lines/area', async (req) => {
    const minLat = Number(req.query.minLat);
    const maxLat = Number(req.query.maxLat);
    const minLon = Number(req.query.minLon);
    const maxLon = Number(req.query.maxLon);
    const limit = Number(req.query.limit ?? 90);
    if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) {
      return { lines: [] };
    }
    const safeLimit = Number.isFinite(limit) ? Math.min(180, Math.max(10, limit)) : 90;
    const snap = (v: number) => (Math.round(v / 0.02) * 0.02).toFixed(2);
    const cacheKey = `${snap(minLat)},${snap(maxLat)},${snap(minLon)},${snap(maxLon)}:${safeLimit}`;
    const lines = await linesAreaCache(cacheKey, () =>
      routeService.getLinesInBounds({ minLat, maxLat, minLon, maxLon }, safeLimit),
    );
    return { lines };
  });

  fastify.get<{
    Querystring: {
      feedId?: string;
      line?: string;
      stopId?: string;
      stopName?: string;
      lat?: string;
      lon?: string;
    };
  }>('/api/lines/timetable', async (req, reply) => {
    const feedId = req.query.feedId?.trim() ?? '';
    const line = req.query.line?.trim() ?? '';
    if (!feedId || !line) {
      return reply.code(400).send({ error: 'feedId e line richiesti' });
    }
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    const timetable = await routeService.getLineTimetable(feedId, line, {
      stopId: req.query.stopId?.trim() || undefined,
      stopName: req.query.stopName?.trim() || undefined,
      lat: Number.isFinite(lat) ? lat : undefined,
      lon: Number.isFinite(lon) ? lon : undefined,
    });
    if (!timetable) {
      return reply.code(404).send({ error: 'Tabella oraria non trovata per questa linea' });
    }
    return timetable;
  });

  fastify.get<{
    Params: { stopId: string };
    Querystring: {
      feedId?: string;
      lat?: string;
      lon?: string;
      name?: string;
      includeSiblings?: string;
    };
  }>('/api/stops/:stopId/arrivals', async (req, reply) => {
    const stopId = safeDecodeParam(req.params.stopId);
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    const includeSiblings =
      req.query.includeSiblings === 'true' || req.query.includeSiblings === '1'
        ? true
        : req.query.includeSiblings === 'false' || req.query.includeSiblings === '0'
          ? false
          : undefined;
    const board = await routeService.getStopArrivals(stopId, {
      feedId: req.query.feedId,
      lat: Number.isFinite(lat) ? lat : undefined,
      lon: Number.isFinite(lon) ? lon : undefined,
      name: req.query.name,
      includeSiblings,
    });
    if (board.arrivals.length === 0) {
      reply.header('cache-control', 'no-store');
    }
    return board;
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string };
  }>('/api/airports/bbox', async (req) => {
    const minLat = Number(req.query.minLat);
    const maxLat = Number(req.query.maxLat);
    const minLon = Number(req.query.minLon);
    const maxLon = Number(req.query.maxLon);
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    ) {
      return { airports: [] };
    }
    return { airports: airportService.getAirportsInBounds({ minLat, maxLat, minLon, maxLon }) };
  });

  fastify.get<{ Querystring: { q?: string } }>('/api/airports/search', async (req) => {
    return { airports: airportService.searchAirports(req.query.q ?? '', 5) };
  });

  fastify.get<{ Params: { code: string } }>('/api/airports/:code/board', async (req, reply) => {
    const board = await airportService.getAirportBoard(safeDecodeParam(req.params.code));
    if (!board) {
      return reply.code(404).send({ error: 'Aeroporto non trovato' });
    }
    return board;
  });

  fastify.get<{
    Querystring: {
      minLat?: string;
      maxLat?: string;
      minLon?: string;
      maxLon?: string;
      fuelType?: string;
      fuel?: string;
      selfOnly?: string;
      max?: string;
    };
  }>('/api/fuel/bbox', async (req, reply) => {
    const minLat = parseFiniteNumber(req.query.minLat);
    const maxLat = parseFiniteNumber(req.query.maxLat);
    const minLon = parseFiniteNumber(req.query.minLon);
    const maxLon = parseFiniteNumber(req.query.maxLon);
    const maxStations = Number(req.query.max);
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    ) {
      reply.header('cache-control', 'no-store');
      return { extractedAt: fuelPriceService.getExtractedAt(), totalStations: 0, stations: [] };
    }
    if (fuelPriceService.getTotalStationsCount() === 0) {
      await fuelPriceService.ensureLoaded();
    }
    const res = fuelPriceService.getStationsInBounds(
      { minLat, maxLat, minLon, maxLon },
      {
        maxStations: Number.isFinite(maxStations)
          ? Math.min(400, Math.max(10, Math.round(maxStations)))
          : 240,
        fuelType: req.query.fuelType ?? req.query.fuel,
        selfOnly: req.query.selfOnly === 'true' || req.query.selfOnly === '1',
      },
    );
    if (res.totalStations === 0 || res.stations.length === 0) {
      reply.header('cache-control', 'no-store');
    }
    return res;
  });

  fastify.get<{
    Querystring: {
      minLat?: string;
      maxLat?: string;
      minLon?: string;
      maxLon?: string;
      fuelType?: string;
      fuel?: string;
      selfOnly?: string;
      max?: string;
    };
  }>('/api/fuel/geojson', async (req, reply) => {
    const minLat = parseFiniteNumber(req.query.minLat);
    const maxLat = parseFiniteNumber(req.query.maxLat);
    const minLon = parseFiniteNumber(req.query.minLon);
    const maxLon = parseFiniteNumber(req.query.maxLon);
    const maxStations = Number(req.query.max);
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    ) {
      reply.header('cache-control', 'no-store');
      return { type: 'FeatureCollection', features: [] };
    }
    if (fuelPriceService.getTotalStationsCount() === 0) {
      await fuelPriceService.ensureLoaded();
    }
    const res = fuelPriceService.getStationsInBounds(
      { minLat, maxLat, minLon, maxLon },
      {
        maxStations: Number.isFinite(maxStations)
          ? Math.min(400, Math.max(10, Math.round(maxStations)))
          : 240,
        fuelType: req.query.fuelType ?? req.query.fuel,
        selfOnly: req.query.selfOnly === 'true' || req.query.selfOnly === '1',
      },
    );
    return {
      type: 'FeatureCollection',
      extractedAt: res.extractedAt,
      features: res.stations.map((s) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [s.lon, s.lat] },
        properties: {
          pickId: `fuel::${encodeURIComponent(s.id)}`,
          id: s.id,
          brand: s.brand,
          name: s.name,
          city: s.city,
          province: s.province,
          address: s.address,
          stationType: s.stationType,
          prices: s.prices,
        },
      })),
    };
  });

  fastify.get<{
    Querystring: { q?: string; lat?: string; lon?: string };
  }>('/api/fuel/search', async (req) => {
    const q = req.query.q ?? '';
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    if (fuelPriceService.getTotalStationsCount() === 0) {
      await fuelPriceService.ensureLoaded();
    }
    return {
      stations: fuelPriceService.searchStations(
        q,
        Number.isFinite(lat) ? lat : undefined,
        Number.isFinite(lon) ? lon : undefined,
        8,
      ),
    };
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string; radius?: string };
  }>('/api/fuel/nearby', async (req, reply) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const radius = req.query.radius !== undefined ? Number(req.query.radius) : 140;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return reply.code(400).send({ error: 'Coordinate non valide' });
    }
    if (fuelPriceService.getTotalStationsCount() === 0) {
      await fuelPriceService.ensureLoaded();
    }
    const station = fuelPriceService.findNearestStation(
      lat,
      lon,
      Number.isFinite(radius) ? Math.min(450, Math.max(20, radius)) : 140,
    );
    if (!station) {
      return reply.code(404).send({ error: 'Nessun distributore nelle vicinanze' });
    }
    return { extractedAt: fuelPriceService.getExtractedAt(), station };
  });

  fastify.get<{ Params: { id: string } }>('/api/fuel/:id', async (req, reply) => {
    if (fuelPriceService.getTotalStationsCount() === 0) {
      await fuelPriceService.ensureLoaded();
    }
    const station = fuelPriceService.getStationById(safeDecodeParam(req.params.id));
    if (!station) {
      return reply.code(404).send({ error: 'Distributore non trovato' });
    }
    return { extractedAt: fuelPriceService.getExtractedAt(), station };
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string; max?: string };
  }>('/api/webcams/bbox', async (req) => {
    const minLat = Number(req.query.minLat);
    const maxLat = Number(req.query.maxLat);
    const minLon = Number(req.query.minLon);
    const maxLon = Number(req.query.maxLon);
    const max = Number(req.query.max);
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    ) {
      return { webcams: [] };
    }
    return {
      webcams: await webcamService.getWebcamsInBounds(
        { minLat, maxLat, minLon, maxLon },
        Number.isFinite(max) ? Math.min(250, Math.max(10, max)) : 180,
      ),
    };
  });

  fastify.get<{ Params: { id: string }; Querystring: { t?: string; refresh?: string } }>(
    '/api/webcams/:id/preview',
    async (req, reply) => {
      const id = safeDecodeParam(req.params.id);
      const bypassCache = req.query.refresh === '1';
      const preview = await webcamService.getWebcamPreview(id, bypassCache);
      if (!preview) {
        return reply.code(404).send({ error: 'Anteprima webcam non disponibile' });
      }
      reply.header('Content-Type', preview.contentType);
      reply.header('Cache-Control', 'public, max-age=30');
      return reply.send(preview.buffer);
    },
  );

  fastify.get<{ Params: { id: string } }>('/api/webcams/:id', async (req, reply) => {
    const cam = await webcamService.getWebcamById(safeDecodeParam(req.params.id));
    if (!cam) {
      return reply.code(404).send({ error: 'Webcam non trovata' });
    }
    return { webcam: cam };
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string; max?: string };
  }>('/api/parkings/bbox', async (req) => {
    const minLat = Number(req.query.minLat);
    const maxLat = Number(req.query.maxLat);
    const minLon = Number(req.query.minLon);
    const maxLon = Number(req.query.maxLon);
    const max = Number(req.query.max);
    if (
      !Number.isFinite(minLat) ||
      !Number.isFinite(maxLat) ||
      !Number.isFinite(minLon) ||
      !Number.isFinite(maxLon)
    ) {
      return {
        total: 0,
        sources: parkingService.getSummary().sources,
        parkings: [],
      };
    }
    return parkingService.getParkingsInBounds(
      { minLat, maxLat, minLon, maxLon },
      Number.isFinite(max) ? Math.min(400, Math.max(10, max)) : 280,
    );
  });

  fastify.get<{
    Querystring: { q?: string; lat?: string; lon?: string };
  }>('/api/parkings/search', async (req) => {
    const q = req.query.q ?? '';
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    return {
      parkings: parkingService.searchParkings(
        q,
        Number.isFinite(lat) ? lat : undefined,
        Number.isFinite(lon) ? lon : undefined,
        8,
      ),
    };
  });

  fastify.get<{ Params: { id: string } }>('/api/parkings/:id', async (req, reply) => {
    const parking = parkingService.getParkingById(safeDecodeParam(req.params.id));
    if (!parking) {
      return reply.code(404).send({ error: 'Parcheggio non trovato' });
    }
    return { parking };
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string; max?: string };
  }>('/api/micromobility/bbox', async (req) => {
    const minLat = Number(req.query.minLat);
    const maxLat = Number(req.query.maxLat);
    const minLon = Number(req.query.minLon);
    const maxLon = Number(req.query.maxLon);
    const max = Number(req.query.max ?? 220);

    if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) {
      return { total: 0, systems: [], items: [] };
    }
    return gbfsService.getMicromobilityInBounds(
      { minLat, maxLat, minLon, maxLon },
      Number.isFinite(max) ? Math.min(400, Math.max(10, max)) : 220,
    );
  });

  fastify.get<{ Params: { id: string } }>('/api/micromobility/:id', async (req, reply) => {
    const item = gbfsService.getItemById(safeDecodeParam(req.params.id));
    if (!item) {
      return reply.code(404).send({ error: 'Veicolo o stazione micromobilità non trovato' });
    }
    return { item };
  });

  fastify.get<{
    Querystring: { q?: string; lat?: string; lon?: string };
  }>('/api/routes/search', async (req) => {
    const q = req.query.q ?? '';
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    return {
      routes: await routeService.searchRoutes(
        q,
        Number.isFinite(lat) ? lat : undefined,
        Number.isFinite(lon) ? lon : undefined,
        8,
      ),
    };
  });

  fastify.get<{
    Querystring: {
      feedId?: string;
      line?: string;
      operator?: string;
      city?: string;
      vehicleType?: string;
    };
  }>('/api/infomobility', async (req) => {
    const validTypes = new Set(['aircraft', 'ship', 'train', 'metro', 'tram', 'bus']);
    const vt = req.query.vehicleType?.trim();
    const alerts = await routeService.getInfomobilityAlerts({
      feedId: req.query.feedId?.trim() || undefined,
      line: req.query.line?.trim() || undefined,
      operator: req.query.operator?.trim() || undefined,
      city: req.query.city?.trim() || undefined,
      vehicleType: vt && validTypes.has(vt) ? (vt as any) : undefined,
    });
    return {
      sources: routeService.getInfomobilitySources().map((s) => ({
        id: s.id,
        name: s.name,
        format: s.format,
      })),
      alerts,
    };
  });

  fastify.get<{
    Querystring: { q?: string };
  }>('/api/trains/search', async (req) => {
    const q = (req.query.q ?? '').trim();
    if (!q) return { trains: [] };
    const trains = await routeService.searchTrainByNumber(q);
    return { trains };
  });

  fastify.get<{
    Querystring: { q?: string; lat?: string; lon?: string; remotePlaces?: string; limit?: string };
  }>('/api/search', async (req) => {
    const q = (req.query.q ?? '').trim();
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    const refLat = Number.isFinite(lat) ? lat : undefined;
    const refLon = Number.isFinite(lon) ? lon : undefined;
    const allowRemote = req.query.remotePlaces !== '0' && req.query.remotePlaces !== 'false';
    const rawLimit = Number(req.query.limit);
    const placeLimit = Number.isFinite(rawLimit) ? Math.min(12, Math.max(5, rawLimit)) : 10;

    if (q.length < 2) {
      return {
        query: q,
        stops: [],
        routes: [],
        vehicles: [],
        airports: [],
        parkings: [],
        fuelStations: [],
        micromobility: [],
        webcams: [],
        places: [],
      };
    }

    const snapLat = refLat !== undefined ? (Math.round(refLat / 0.05) * 0.05).toFixed(2) : '';
    const snapLon = refLon !== undefined ? (Math.round(refLon / 0.05) * 0.05).toFixed(2) : '';
    const searchKey = `${q.toLowerCase()}|${snapLat},${snapLon}|${placeLimit}|${allowRemote ? 1 : 0}`;
    return searchCache(searchKey, async () => {
      const [stops, routes, places] = await Promise.all([
        routeService.searchStops(q, refLat, refLon, 8),
        routeService.searchRoutes(q, refLat, refLon, 6),
        Promise.race([
          geocodingService.searchPlaces(q, refLat, refLon, placeLimit, { allowRemote }),
          new Promise<Awaited<ReturnType<typeof geocodingService.searchPlaces>>>((resolve) =>
            setTimeout(() => resolve([]), 1_800),
          ),
        ]),
      ]);

      return {
        query: q,
        stops,
        routes,
        vehicles: geocodingService.searchLiveVehicles(store, q, refLat, refLon, 8),
        airports: airportService.searchAirports(q, 5),
        parkings: parkingService.searchParkings(q, refLat, refLon, 6),
        fuelStations: fuelPriceService.searchStations(q, refLat, refLon, 6),
        micromobility: gbfsService.searchItems(q, refLat, refLon, 5),
        webcams: webcamService.searchWebcams(q, 4),
        places,
      };
    });
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string; name?: string };
  }>('/api/reverse', async (req, reply) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return reply.code(400).send({ error: 'Coordinate non valide' });
    }
    const place = await geocodingService.reverseGeocode(lat, lon, req.query.name);
    return { place };
  });

  fastify.get<{
    Querystring: {
      fromLat?: string;
      fromLon?: string;
      fromName?: string;
      toLat?: string;
      toLon?: string;
      toName?: string;
      departureMs?: string;
      arriveByMs?: string;
      sort?: string;
      mode?: string;
    };
  }>('/api/plan', async (req, reply) => {
    const fromLat = Number(req.query.fromLat);
    const fromLon = Number(req.query.fromLon);
    const toLat = Number(req.query.toLat);
    const toLon = Number(req.query.toLon);
    if (![fromLat, fromLon, toLat, toLon].every(Number.isFinite)) {
      return reply.code(400).send({ error: 'Coordinate di partenza o destinazione non valide' });
    }
    const departureMs = req.query.departureMs !== undefined ? Number(req.query.departureMs) : undefined;
    const arriveByMs = req.query.arriveByMs !== undefined ? Number(req.query.arriveByMs) : undefined;
    const safeDep = Number.isFinite(departureMs) ? departureMs : undefined;
    const safeArr = Number.isFinite(arriveByMs) ? arriveByMs : undefined;
    const bucket = (ms: number | undefined) => (ms !== undefined ? Math.floor(ms / 300_000) : 'now');
    const coordKey = (n: number) => (Math.round(n / 0.0005) * 0.0005).toFixed(4);
    const planKey = `${coordKey(fromLat)},${coordKey(fromLon)}>${coordKey(toLat)},${coordKey(toLon)}|${req.query.mode ?? 'all'}|${req.query.sort ?? 'recommended'}|d:${bucket(safeDep)}|a:${bucket(safeArr)}`;
    return planInFlight(planKey, () =>
      tripPlannerService.planTrip(
        { lat: fromLat, lon: fromLon, name: req.query.fromName?.trim() || undefined },
        { lat: toLat, lon: toLon, name: req.query.toName?.trim() || undefined },
        {
          departureMs: safeDep,
          arriveByMs: safeArr,
          sort: req.query.sort as any,
          mode: req.query.mode as any,
        },
      ),
    );
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string; radius?: string; fuelType?: string };
  }>('/api/nearby', async (req, reply) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const radius = req.query.radius !== undefined ? Number(req.query.radius) : 850;
    const fuelType = req.query.fuelType?.trim() || 'Benzina';
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return reply.code(400).send({ error: 'Coordinate non valide' });
    }
    return tripPlannerService.getNearbyHub(
      lat,
      lon,
      Number.isFinite(radius) ? Math.min(5000, Math.max(50, Math.round(radius))) : 850,
      fuelType,
    );
  });

  fastify.get<{
    Querystring: {
      minLat?: string;
      maxLat?: string;
      minLon?: string;
      maxLon?: string;
      layers?: string;
      essentialsType?: string;
      max?: string;
    };
  }>('/api/everyday/bbox', async (req, reply) => {
    const minLat = parseFiniteNumber(req.query.minLat);
    const maxLat = parseFiniteNumber(req.query.maxLat);
    const minLon = parseFiniteNumber(req.query.minLon);
    const maxLon = parseFiniteNumber(req.query.maxLon);
    if (![minLat, maxLat, minLon, maxLon].every(Number.isFinite)) {
      reply.header('cache-control', 'no-store');
      return { total: 0, counts: {}, items: [], ztlZones: [] };
    }
    const layers = (req.query.layers || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean) as EverydayLayerKey[];
    const essentialsType = (req.query.essentialsType || 'all') as EverydayEssentialsSubfilter;
    const maxRaw = Number(req.query.max);
    const maxTotal = Number.isFinite(maxRaw) ? Math.min(480, Math.max(40, maxRaw)) : 320;
    const result = await everydayService.getInBounds(
      { minLat, maxLat, minLon, maxLon },
      layers,
      { essentialsSubfilter: essentialsType, maxTotal },
    );
    if (result.total === 0) {
      reply.header('cache-control', 'no-store');
    }
    return result;
  });

  fastify.get<{ Params: { id: string } }>('/api/everyday/:id', async (req, reply) => {
    const item = everydayService.getById(safeDecodeParam(req.params.id));
    if (!item) {
      return reply.code(404).send({ error: 'Punto non trovato in cache' });
    }
    return { item };
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string };
  }>('/api/environment/point', async (req, reply) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return reply.code(400).send({ error: 'Coordinate non valide' });
    }
    return everydayService.getEnvironmentPoint(lat, lon);
  });

  fastify.get<{
    Querystring: { q?: string; limit?: string };
  }>('/api/rfi/stations', async (req, reply) => {
    try {
      const q = (req.query.q || '').trim();
      const limitNum = Number(req.query.limit);
      const limit = Number.isFinite(limitNum) ? Math.min(100, Math.max(1, Math.round(limitNum))) : 25;
      const result = await rfiStationService.searchStations(q, limit);
      reply.header('cache-control', 'public, max-age=3600, stale-while-revalidate=86400');
      return result;
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Errore caricamento stazioni RFI',
      });
    }
  });

  fastify.get('/api/rfi/demo-boards', async (_req, reply) => {
    reply.header('cache-control', 'public, max-age=15, stale-while-revalidate=60');
    return rfiStationService.getWarmDemoBoards();
  });

  fastify.get<{
    Querystring: { placeId?: string; arrivals?: string; refresh?: string };
  }>('/api/rfi/monitor', async (req, reply) => {
    const placeId = Number(req.query.placeId);
    if (!Number.isInteger(placeId) || placeId <= 0) {
      return reply.code(400).send({ error: 'Parametro placeId non valido' });
    }
    const arrivals = req.query.arrivals === 'true' || req.query.arrivals === '1';
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    try {
      const board = await rfiStationService.getMonitor(placeId, arrivals, forceRefresh);
      reply.header('cache-control', 'public, max-age=15, stale-while-revalidate=45');
      return board;
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'Errore caricamento tabellone RFI',
      });
    }
  });

  fastify.get<{
    Querystring: { numero?: string };
  }>('/api/rfi/train-track', async (req) => {
    const numero = (req.query.numero || '').trim();
    if (!numero) return { found: false };

    // Always treat ViaggiaTreno as the authoritative source for clicked train details.
    // (/api/rfi/monitor remains strictly pure iechub.rfi.it.)
    const candidates = geocodingService.searchLiveVehicles(store, numero, undefined, undefined, 12);
    const escaped = numero.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const numRe = new RegExp(`(?:^|\\D)${escaped}(?:$|\\D)`);
    const matched = candidates.find(
      (v) =>
        v.type === 'train' &&
        (numRe.test(v.callsign || '') || numRe.test(v.id) || numRe.test(v.meta?.routeId || '')),
    );

    const vtStatus = await viaggiatrenoService.getTrainStatusByNumber(numero);
    const vehiclePayload = matched
      ? {
          id: matched.id,
          lat: matched.lat,
          lon: matched.lon,
          line: matched.callsign || numero,
          callsign: matched.callsign,
          operator: matched.meta?.operator,
          speedKmh: Math.round((matched.speed || 0) * 3.6),
          heading: matched.heading,
        }
      : undefined;

    if (vtStatus && vtStatus.stops.length > 0) {
      const now = Date.now();
      const mappedStops = vtStatus.stops.map((vs, idx) => {
        const plat = vs.confirmedPlatform || vs.scheduledPlatform || vs.platform;
        const realMs = vs.realDepartureMs ?? vs.realArrivalMs ?? vs.realTimeMs;
        const schedMs = vs.scheduledDepartureMs ?? vs.scheduledArrivalMs ?? vs.scheduledTimeMs;
        const isPassed = Boolean(
          vtStatus.arrived || (realMs !== undefined && realMs < now - 60_000),
        );
        return {
          id: `vt-${numero}-${idx}`,
          name: vs.name,
          lat: matched?.lat ?? 0,
          lon: matched?.lon ?? 0,
          sequence: idx + 1,
          scheduledTimeMs: schedMs,
          realTimeMs: realMs,
          scheduledArrivalMs: vs.scheduledArrivalMs,
          realArrivalMs: vs.realArrivalMs,
          scheduledDepartureMs: vs.scheduledDepartureMs,
          realDepartureMs: vs.realDepartureMs,
          delaySec: vs.delaySec,
          isPassed,
          isNext: false,
          platformLabel: plat,
          scheduledPlatform: vs.scheduledPlatform,
          confirmedPlatform: vs.confirmedPlatform,
          isPlatformConfirmed: Boolean(vs.confirmedPlatform),
        };
      });
      const firstUpcomingIdx = mappedStops.findIndex((s) => !s.isPassed);
      if (firstUpcomingIdx >= 0) {
        mappedStops[firstUpcomingIdx].isNext = true;
      }

      return {
        found: true,
        vehicle: vehiclePayload,
        route: {
          vehicleId: matched?.id ?? `vt-${numero}`,
          routeShortName: vtStatus.category ? `${vtStatus.category} ${vtStatus.trainNumber}` : vtStatus.trainNumber,
          routeLongName: [vtStatus.origin, vtStatus.destination].filter(Boolean).join(' → ') || undefined,
          destination: vtStatus.destination,
          nextStop: firstUpcomingIdx >= 0 ? mappedStops[firstUpcomingIdx] : undefined,
          previousStops: mappedStops.filter((s) => s.isPassed),
          upcomingStops: mappedStops.filter((s) => !s.isPassed),
          allStops: mappedStops,
          shape: [],
          trail: [],
          delaySec: vtStatus.delaySec,
          isCancelled: vtStatus.cancelled,
          lastDetectedStopName: vtStatus.lastDetectedStopName,
          lastDetectedTimeMs: vtStatus.lastDetectedTimeMs,
          officialNotice: vtStatus.officialNotice,
          anomalyType: vtStatus.anomalyType,
          viaggiatrenoUrl: vtStatus.viaggiatrenoUrl,
          smartCaringNotices: vtStatus.smartCaringNotices,
          source: 'gtfs' as const,
        },
      };
    }

    if (!matched) return { found: false };
    const route = await routeService.getVehicleRoute(matched.id);
    return {
      found: true,
      vehicle: vehiclePayload,
      route,
    };
  });

  return {
    fastify,
    store,
    gateway,
    routeService,
    airportService,
    fuelPriceService,
    gbfsService,
    parkingService,
    webcamService,
    geocodingService,
    tripPlannerService,
    everydayService,
  };
}
