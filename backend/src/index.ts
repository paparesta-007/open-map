import './loadEnv.js';
import { createServerApp } from './app.js';
import { SCHEDULE_TRANSIT_FEEDS } from './config/transitFeeds.js';
import { FlightWorker } from './workers/flightWorker.js';
import { ScheduleWorker } from './workers/scheduleWorker.js';
import { ShipWorker } from './workers/shipWorker.js';
import { TransitWorker } from './workers/transitWorker.js';

const PORT = Number(process.env.PORT || 4000);
const VEHICLE_TTL_MS = Number(process.env.VEHICLE_TTL_MS || 120_000);
const BROADCAST_INTERVAL_MS = Number(process.env.BROADCAST_INTERVAL_MS || 2_000);

async function bootstrap(): Promise<void> {
  const { fastify, store, gateway, routeService, fuelPriceService, parkingService } =
    await createServerApp({
    corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
    ttlMs: VEHICLE_TTL_MS,
    broadcastIntervalMs: BROADCAST_INTERVAL_MS,
  });

  store.startCleanup();

  const flightWorker = new FlightWorker(store, {
    getFocusPoints: () => gateway.getActiveFocusPoints('aircraft'),
    shouldPoll: () => gateway.hasActiveSubscribersFor('aircraft'),
  });
  const shipWorker = new ShipWorker(store, {
    getFocusPoints: () => gateway.getActiveFocusPoints('ship'),
    shouldPoll: () => gateway.hasActiveSubscribersFor('ship'),
  });
  gateway.setViewportFocusListener((lat, lon, activeTypes) => {
    if (activeTypes.aircraft) {
      flightWorker.triggerViewportFetch(lat, lon);
    }
    if (activeTypes.ship) {
      shipWorker.triggerViewportFetch(lat, lon);
    }
  });
  gateway.setViewportBBoxListener((bbox) => {
    routeService.warmFeedsForBBox(bbox);
  });

  const transitWorker = new TransitWorker(store);
  transitWorker.setActiveViewportsProvider(() => gateway.getActiveViewports());
  routeService.registerFeeds([...transitWorker.getFeeds(), ...SCHEDULE_TRANSIT_FEEDS]);
  const routeShortNameCache = new Map<string, Map<string, string>>();
  transitWorker.setRouteShortNameProvider((feedId, rawRouteId) => {
    let map = routeShortNameCache.get(feedId);
    if (!map) {
      const sqlRoutes = routeService.getSqliteStore().getFeedRoutes(feedId);
      if (!sqlRoutes || sqlRoutes.size === 0) return undefined;
      map = new Map<string, string>();
      for (const [rId, rMeta] of sqlRoutes) {
        const sn = (rMeta.shortName || '').trim();
        if (sn) map.set(rId, sn);
      }
      routeShortNameCache.set(feedId, map);
    }
    return map.get(rawRouteId);
  });
  const scheduleWorker = new ScheduleWorker(store, routeService, {
    shouldEmit: () => gateway.getClientCount() > 0,
  });

  const HOST = process.env.HOST || (process.env.NODE_ENV === 'production' ? '127.0.0.1' : '0.0.0.0');
  await fastify.listen({ port: PORT, host: HOST });
  console.log(`[Server] Backend LiveTracking in ascolto su http://${HOST}:${PORT} (WS: /ws)`);

  gateway.start();
  flightWorker.start();
  shipWorker.start();
  transitWorker.start();
  if (process.env.ENABLE_SCHEDULE_WORKER !== 'false') {
    scheduleWorker.start();
  }
  if (process.env.LAZY_FUEL_SERVICE !== 'true') {
    fuelPriceService.start();
  }
  parkingService.setShouldPollProvider(() => gateway.getClientCount() > 0);
  parkingService.start();
  routeService.startBackgroundCacheRefresh();
  void routeService.prewarmFeeds(undefined, 1);

  let isShuttingDown = false;
  const shutdown = async () => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    flightWorker.stop();
    shipWorker.stop();
    transitWorker.stop();
    scheduleWorker.stop();
    fuelPriceService.stop();
    parkingService.stop();
    routeService.stopBackgroundCacheRefresh();
    gateway.stop();
    store.stopCleanup();
    routeService.getSqliteStore().closeAll();
    try {
      await fastify.close();
    } catch {
      // ignore close error on shutdown
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

bootstrap().catch((err) => {
  console.error('[Server] Errore fatale avvio:', err);
  process.exit(1);
});
