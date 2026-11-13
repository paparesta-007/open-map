import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { DEFAULT_TRANSIT_FEEDS, type TransitFeedConfig } from './config/transitFeeds.js';
import type { FlightEnrichmentService } from './services/flightEnrichmentService.js';
import { RouteService } from './services/routeService.js';
import { InMemorySpatialStore } from './store/spatialStore.js';
import { ClientGateway } from './ws/clientGateway.js';

export interface AppContext {
  fastify: FastifyInstance;
  store: InMemorySpatialStore;
  gateway: ClientGateway;
  routeService: RouteService;
}

export async function createServerApp(options?: {
  corsOrigin?: string;
  ttlMs?: number;
  broadcastIntervalMs?: number;
  feeds?: TransitFeedConfig[];
  flightEnrichment?: FlightEnrichmentService;
}): Promise<AppContext> {
  const fastify = Fastify({ logger: false });
  const corsOrigin = options?.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173';

  await fastify.register(cors, {
    origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((s) => s.trim()),
  });

  const store = new InMemorySpatialStore(options?.ttlMs ?? 120_000);
  const gateway = new ClientGateway(fastify.server, store, options?.broadcastIntervalMs ?? 2_000);
  const routeService = new RouteService(store, options?.feeds ?? DEFAULT_TRANSIT_FEEDS, {
    flightEnrichment: options?.flightEnrichment,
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

  fastify.get<{ Params: { id: string } }>('/api/vehicles/:id/route', async (req, reply) => {
    const decodedId = decodeURIComponent(req.params.id);
    const details = await routeService.getVehicleRoute(decodedId);
    if (!details) {
      return reply.code(404).send({ error: 'Veicolo non trovato o scaduto' });
    }
    return details;
  });

  fastify.get<{
    Querystring: { minLat?: string; maxLat?: string; minLon?: string; maxLon?: string };
  }>('/api/stops/bbox', async (req) => {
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
      return { stops: [] };
    }
    const stops = await routeService.getStopsInBounds(
      { minLat, maxLat, minLon, maxLon },
      220,
    );
    return { stops };
  });

  fastify.get<{
    Querystring: { lat?: string; lon?: string; radius?: string };
  }>('/api/stops/nearby', async (req, reply) => {
    const lat = Number(req.query.lat);
    const lon = Number(req.query.lon);
    const radius = req.query.radius !== undefined ? Number(req.query.radius) : 55;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
      return reply.code(400).send({ error: 'Coordinate non valide' });
    }
    const stop = await routeService.findNearbyStop(
      lat,
      lon,
      Number.isFinite(radius) ? Math.min(200, Math.max(10, radius)) : 55,
    );
    if (!stop) {
      return reply.code(404).send({ error: 'Nessuna fermata nelle vicinanze' });
    }
    return stop;
  });

  fastify.get<{
    Querystring: { q?: string; lat?: string; lon?: string };
  }>('/api/stops/search', async (req) => {
    const q = req.query.q ?? '';
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    const stops = await routeService.searchStops(
      q,
      Number.isFinite(lat) ? lat : undefined,
      Number.isFinite(lon) ? lon : undefined,
      6,
    );
    return { stops };
  });

  fastify.get<{
    Querystring: { feedId?: string; line?: string };
  }>('/api/lines/shape', async (req) => {
    const feedId = req.query.feedId ?? '';
    const line = req.query.line ?? '';
    if (!feedId || !line) return { shape: [] };
    const shape = await routeService.getLineShape(feedId, line);
    return { shape };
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
  }>('/api/stops/:stopId/arrivals', async (req) => {
    const stopId = decodeURIComponent(req.params.stopId);
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    return routeService.getStopArrivals(stopId, {
      feedId: req.query.feedId,
      lat: Number.isFinite(lat) ? lat : undefined,
      lon: Number.isFinite(lon) ? lon : undefined,
      name: req.query.name,
      includeSiblings: req.query.includeSiblings === 'true' || req.query.includeSiblings === '1',
    });
  });

  return { fastify, store, gateway, routeService };
}
