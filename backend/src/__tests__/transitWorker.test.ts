import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import GtfsRealtimeBindings from 'gtfs-realtime-bindings';
import { afterEach, describe, expect, it } from 'vitest';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import { TransitWorker } from '../workers/transitWorker.js';
import type { TransitFeedConfig } from '../config/transitFeeds.js';

describe('TransitWorker GTFS-RT Protobuf ingestion', () => {
  let server: ReturnType<typeof createServer> | null = null;

  afterEach(async () => {
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = null;
    }
  });

  it('decodes GTFS-RT VehiclePositions protobuf, classifies tram vs bus, and preserves stationary heading', async () => {
    let currentBearing: number | undefined = 92;
    let currentSpeed: number | undefined = 7.5;

    server = createServer((_req, res) => {
      const msg = GtfsRealtimeBindings.transit_realtime.FeedMessage.fromObject({
        header: {
          gtfsRealtimeVersion: '2.0',
          timestamp: Math.floor(Date.now() / 1000),
        },
        entity: [
          {
            id: 'entity-1',
            vehicle: {
              trip: {
                tripId: 'T_15_A',
                routeId: '15U',
                directionId: 0,
              },
              vehicle: {
                id: '3210',
                label: '15',
              },
              position: {
                latitude: 45.0703,
                longitude: 7.6869,
                ...(currentBearing !== undefined ? { bearing: currentBearing } : {}),
                ...(currentSpeed !== undefined ? { speed: currentSpeed } : {}),
              },
              stopId: 'STOP_CASTELLO',
              currentStopSequence: 8,
              currentStatus: 'IN_TRANSIT_TO',
            },
          },
        ],
      });

      const encoded = GtfsRealtimeBindings.transit_realtime.FeedMessage.encode(msg).finish();
      res.writeHead(200, { 'Content-Type': 'application/x-protobuf' });
      res.end(Buffer.from(encoded));
    });

    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as AddressInfo).port;

    const testFeed: TransitFeedConfig = {
      id: 'torino-gtt',
      city: 'Torino',
      operator: 'GTT Torino',
      url: `http://127.0.0.1:${port}/vehicle_position.pb`,
      defaultType: 'bus',
      classify: (routeId) => {
        const clean = routeId.replace(/U$/i, '');
        return {
          type: clean === '15' ? 'tram' : 'bus',
          cleanRoute: clean,
          callsign: `Tram ${clean}`,
        };
      },
    };

    const store = new InMemorySpatialStore(60_000);
    const worker = new TransitWorker(store, [testFeed]);

    await worker.pollAll();

    const rec = store.get('torino-gtt:3210');
    expect(rec).toBeDefined();
    expect(rec?.type).toBe('tram');
    expect(rec?.callsign).toBe('Tram 15');
    expect(rec?.heading).toBe(92);
    expect(rec?.meta?.tripId).toBe('T_15_A');
    expect(rec?.meta?.rawRouteId).toBe('15U');
    expect(rec?.meta?.vehicleRawId).toBe('3210');
    expect(rec?.meta?.stopId).toBe('STOP_CASTELLO');

    // Simulate stationary stop 10 seconds later without bearing/speed in feed:
    // heading must stay at 92 degrees instead of snapping to 0
    store.upsert({ ...rec!, updatedAt: Date.now() - 10_000 });
    currentBearing = undefined;
    currentSpeed = undefined;

    await worker.pollAll();
    const afterStop = store.get('torino-gtt:3210');
    expect(afterStop?.speed).toBe(0);
    expect(afterStop?.heading).toBe(92);
  });
});
