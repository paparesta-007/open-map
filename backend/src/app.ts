import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import { DEFAULT_TRANSIT_FEEDS, type TransitFeedConfig } from './config/transitFeeds.js';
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
}): Promise<AppContext> {
  const fastify = Fastify({ logger: false });
  const corsOrigin = options?.corsOrigin ?? process.env.CORS_ORIGIN ?? 'http://localhost:5173';

  await fastify.register(cors, {
    origin: corsOrigin === '*' ? true : corsOrigin.split(',').map((s) => s.trim()),
  });

  const store = new InMemorySpatialStore(options?.ttlMs ?? 120_000);
  const gateway = new ClientGateway(fastify.server, store, options?.broadcastIntervalMs ?? 2_000);
  const routeService = new RouteService(store, options?.feeds ?? DEFAULT_TRANSIT_FEEDS);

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
    Params: { stopId: string };
    Querystring: { feedId?: string; lat?: string; lon?: string; name?: string };
  }>('/api/stops/:stopId/arrivals', async (req) => {
    const stopId = decodeURIComponent(req.params.stopId);
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    return routeService.getStopArrivals(stopId, {
      feedId: req.query.feedId,
      lat: Number.isFinite(lat) ? lat : undefined,
      lon: Number.isFinite(lon) ? lon : undefined,
      name: req.query.name,
    });
  });

  return { fastify, store, gateway, routeService };
}
