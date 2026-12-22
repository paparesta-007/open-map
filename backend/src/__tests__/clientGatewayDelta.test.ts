import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { InMemorySpatialStore } from '../store/spatialStore.js';
import type { VehicleRecord } from '../types.js';
import { ClientGateway } from '../ws/clientGateway.js';

function makeVehicle(id: string, lat: number, lon: number, updatedAt: number): VehicleRecord {
  return {
    id,
    type: 'bus',
    callsign: `Linea ${id}`,
    lat,
    lon,
    altitude: 240,
    heading: 90,
    speed: 10,
    updatedAt,
    meta: { source: 'torino-gtt', routeId: '59' },
  };
}

function attachCollector(ws: WebSocket): Array<Record<string, unknown>> {
  const msgs: Array<Record<string, unknown>> = [];
  ws.on('message', (data) => {
    msgs.push(JSON.parse(data.toString()) as Record<string, unknown>);
  });
  return msgs;
}

async function waitForMatch(
  msgs: Array<Record<string, unknown>>,
  pred: (m: Record<string, unknown>) => boolean,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const hit = msgs.find(pred);
    if (hit) return hit;
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timeout waiting for matching WS message (received ${msgs.length})`);
}

describe('ClientGateway WebSocket Delta Updates', () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  it('sends initial snapshot on subscribe(delta: true) and only moved/added/removed vehicles on subsequent ticks', async () => {
    const store = new InMemorySpatialStore(120_000);
    const now = Date.now();
    store.upsert(makeVehicle('v1', 45.061, 7.671, now));
    store.upsert(makeVehicle('v2', 45.062, 7.672, now));
    store.upsert(makeVehicle('v3', 45.063, 7.673, now));
    store.upsert(makeVehicle('v4', 45.064, 7.674, now));

    const server = http.createServer();
    const gateway = new ClientGateway(server, store, 100);
    gateway.start();

    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const addr = server.address() as { port: number };

    const sockets: WebSocket[] = [];
    cleanups.push(async () => {
      for (const s of sockets) {
        try {
          s.terminate();
        } catch {
          // ignore
        }
      }
      gateway.stop();
      server.closeAllConnections?.();
      await new Promise<void>((res) => server.close(() => res()));
    });

    // 1. Legacy client without delta: true keeps receiving full snapshots
    const legacyWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
    sockets.push(legacyWs);
    const legacyMsgs = attachCollector(legacyWs);
    await new Promise<void>((res) => legacyWs.once('open', () => res()));
    legacyWs.send(
      JSON.stringify({
        type: 'subscribe',
        bbox: { minLat: 45.05, maxLat: 45.08, minLon: 7.66, maxLon: 7.70 },
        altitude: 3000,
        filters: ['bus'],
      }),
    );
    await waitForMatch(legacyMsgs, (m) => m.type === 'snapshot' && (m.vehicles as VehicleRecord[]).length === 4);

    // 2. Modern client with delta: true
    const deltaWs = new WebSocket(`ws://127.0.0.1:${addr.port}/ws`);
    sockets.push(deltaWs);
    const deltaMsgs = attachCollector(deltaWs);
    await new Promise<void>((res) => deltaWs.once('open', () => res()));
    deltaWs.send(
      JSON.stringify({
        type: 'subscribe',
        bbox: { minLat: 45.05, maxLat: 45.08, minLon: 7.66, maxLon: 7.70 },
        altitude: 3000,
        filters: ['bus'],
        delta: true,
      }),
    );

    const firstSnap = await waitForMatch(
      deltaMsgs,
      (m) =>
        m.type === 'snapshot' &&
        m.subscribed === true &&
        (m.vehicles as VehicleRecord[]).length === 4,
    );
    expect(firstSnap.type).toBe('snapshot');
    deltaMsgs.length = 0;
    legacyMsgs.length = 0;

    // 3. Mutate v1 (moved), v2 (removed), v5 (added); v3 & v4 stay unchanged
    const t2 = Date.now() + 50;
    store.upsert(makeVehicle('v1', 45.0615, 7.6715, t2));
    store.delete('v2');
    store.upsert(makeVehicle('v5', 45.065, 7.675, t2));

    const deltaMsg = await waitForMatch(deltaMsgs, (m) => m.type === 'delta');
    const upsertedIds = (deltaMsg.upserted as VehicleRecord[]).map((v) => v.id).sort();
    const removedIds = (deltaMsg.removed as string[]).slice().sort();
    expect(upsertedIds).toEqual(['v1', 'v5']);
    expect(removedIds).toEqual(['v2']);

    // Legacy client receives updated full snapshot without delta
    const legacyTick = await waitForMatch(
      legacyMsgs,
      (m) => m.type === 'snapshot' && (m.vehicles as VehicleRecord[]).some((v) => v.id === 'v5'),
    );
    expect(legacyTick.type).toBe('snapshot');
    expect((legacyTick.vehicles as VehicleRecord[]).some((v) => v.id === 'v2')).toBe(false);
  });
});
