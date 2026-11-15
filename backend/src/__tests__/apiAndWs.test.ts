import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { createServerApp, type AppContext } from '../app.js';
import type { AddressInfo } from 'node:net';

describe('API & WebSocket Gateway Integration', () => {
  let ctx: AppContext;
  let baseUrl = '';
  let wsUrl = '';

  beforeAll(async () => {
    ctx = await createServerApp({ ttlMs: 60_000, broadcastIntervalMs: 10_000, feeds: [] });
    await ctx.fastify.listen({ port: 0, host: '127.0.0.1' });
    const port = (ctx.fastify.server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;
    wsUrl = `ws://127.0.0.1:${port}/ws`;

    ctx.store.upsert({
      id: 'torino-gtt:9643U',
      type: 'bus',
      callsign: 'Linea 2',
      lat: 45.07,
      lon: 7.68,
      altitude: 0,
      speed: 9.5,
      heading: 180,
      updatedAt: Date.now(),
      meta: { operator: 'GTT Torino', city: 'Torino', routeId: '2' },
    });
  });

  afterAll(async () => {
    ctx.gateway.stop();
    ctx.store.stopCleanup();
    await ctx.fastify.close();
  });

  it('serves /health and /api/vehicles/:id/route accurately', async () => {
    const healthRes = await fetch(`${baseUrl}/health`);
    expect(healthRes.status).toBe(200);
    const health = await healthRes.json();
    expect(health.status).toBe('ok');
    expect(health.stats.bus).toBe(1);

    const vehRes = await fetch(
      `${baseUrl}/api/vehicles/${encodeURIComponent('torino-gtt:9643U')}`,
    );
    expect(vehRes.status).toBe(200);
    const vehBody = await vehRes.json();
    expect(vehBody.vehicle?.id).toBe('torino-gtt:9643U');
    expect(vehBody.vehicle?.callsign).toBe('Linea 2');

    const missingVehRes = await fetch(`${baseUrl}/api/vehicles/unknown-id`);
    expect(missingVehRes.status).toBe(404);

    const routeRes = await fetch(
      `${baseUrl}/api/vehicles/${encodeURIComponent('torino-gtt:9643U')}/route`,
    );
    expect(routeRes.status).toBe(200);
    const route = await routeRes.json();
    expect(route.vehicleId).toBe('torino-gtt:9643U');

    const missingRes = await fetch(`${baseUrl}/api/vehicles/unknown-id/route`);
    expect(missingRes.status).toBe(404);
  });

  it('streams filtered snapshots over WebSocket and cleans up client sessions on close', async () => {
    const ws = new WebSocket(wsUrl);

    const firstSnapshot = await new Promise<{ vehicles: Array<{ id: string }> }>((resolve, reject) => {
      ws.once('message', (raw) => resolve(JSON.parse(raw.toString())));
      ws.once('error', reject);
    });

    expect(firstSnapshot.vehicles.some((v) => v.id === 'torino-gtt:9643U')).toBe(true);
    expect(ctx.gateway.getClientCount()).toBe(1);

    // Filter to aircraft only -> bus should be excluded
    const filteredSnapshotPromise = new Promise<{ vehicles: Array<{ id: string }> }>((resolve) => {
      ws.once('message', (raw) => resolve(JSON.parse(raw.toString())));
    });
    ws.send(
      JSON.stringify({
        type: 'subscribe',
        bbox: { minLat: 44, maxLat: 46, minLon: 7, maxLon: 8 },
        altitude: 15_000,
        filters: ['aircraft'],
      }),
    );

    const filtered = await filteredSnapshotPromise;
    expect(filtered.vehicles).toHaveLength(0);

    // Disconnect and verify zero leaked client sessions
    await new Promise<void>((resolve) => {
      ws.once('close', () => resolve());
      ws.close();
    });
    // Allow close tick to settle on server
    await new Promise((r) => setTimeout(r, 40));
    expect(ctx.gateway.getClientCount()).toBe(0);
  });
});
