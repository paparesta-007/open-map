import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createServerApp, type AppContext } from '../app.js';
import { classifyAircraftSize } from '../workers/flightWorker.js';
import type { VehicleRouteResponse } from '../types.js';

describe('Aircraft size classification, Airport Board API & Full Stops', () => {
  let ctx: AppContext;
  let baseUrl = '';

  beforeAll(async () => {
    ctx = await createServerApp({ ttlMs: 60_000, broadcastIntervalMs: 10_000, feeds: [] });
    await ctx.fastify.listen({ port: 0, host: '127.0.0.1' });
    const port = (ctx.fastify.server.address() as AddressInfo).port;
    baseUrl = `http://127.0.0.1:${port}`;

    // Aircraft heading toward Milan Malpensa (MXP: 45.6301, 8.7255) from SE
    ctx.store.upsert({
      id: '3c6444',
      type: 'aircraft',
      callsign: 'TST123A',
      lat: 45.45,
      lon: 8.95,
      altitude: 2200,
      speed: 135,
      heading: 318, // NW toward MXP
      updatedAt: Date.now(),
      meta: {
        aircraftType: 'A359',
        aircraftSize: 'heavy',
        airline: 'Lufthansa',
        origin: 'FRA',
        destination: 'MXP',
      },
    });

    // Aircraft departing Milan Malpensa (MXP) heading S
    ctx.store.upsert({
      id: '4ca111',
      type: 'aircraft',
      callsign: 'TST456B',
      lat: 45.52,
      lon: 8.75,
      altitude: 1600,
      speed: 145,
      heading: 170,
      updatedAt: Date.now(),
      meta: {
        aircraftType: 'B738',
        aircraftSize: 'medium',
        airline: 'Ryanair',
      },
    });

    // Metro/Bus with 15 remaining stops (>10) via LiveRouteProvider
    ctx.store.upsert({
      id: 'milano-atm:M1-101',
      type: 'metro',
      callsign: 'M1',
      lat: 45.4642,
      lon: 9.19,
      altitude: 0,
      speed: 11,
      heading: 90,
      updatedAt: Date.now(),
      meta: { operator: 'ATM Milano', city: 'Milano', routeId: 'M1' },
    });

    ctx.routeService.registerLiveRouteProvider('milano-atm', async (vehicle): Promise<VehicleRouteResponse> => {
      const prev = Array.from({ length: 4 }, (_, i) => ({
        stopId: `S-PREV-${i + 1}`,
        stopName: `Fermata Precedente ${i + 1}`,
        lat: 45.46 + i * 0.001,
        lon: 9.16 + i * 0.003,
        sequence: i + 1,
        passed: true,
        delaySeconds: 0,
      }));
      const next = Array.from({ length: 14 }, (_, i) => ({
        stopId: `S-NEXT-${i + 1}`,
        stopName: `Fermata Successiva ${i + 1}`,
        lat: 45.465 + i * 0.001,
        lon: 9.192 + i * 0.003,
        sequence: i + 5,
        passed: false,
        delaySeconds: 30,
      }));
      return {
        vehicleId: vehicle.id,
        routeShortName: 'M1',
        routeLongName: 'Sesto FS — Rho Fiera',
        previousStops: prev,
        upcomingStops: next,
        nextStop: next[0],
        shape: prev.concat(next).map((s) => [s.lat, s.lon] as [number, number]),
      };
    });
  });

  afterAll(async () => {
    ctx.gateway.stop();
    ctx.store.stopCleanup();
    await ctx.fastify.close();
  });

  it('classifies aircraft sizes cleanly for FR24 icon variants', () => {
    expect(classifyAircraftSize('B77W')).toBe('heavy');
    expect(classifyAircraftSize('A388')).toBe('heavy');
    expect(classifyAircraftSize('A320')).toBe('medium');
    expect(classifyAircraftSize('B738')).toBe('medium');
    expect(classifyAircraftSize('AT76')).toBe('regional');
    expect(classifyAircraftSize('E190')).toBe('medium'); // E190/E195 single-aisle jet
    expect(classifyAircraftSize('E175')).toBe('regional');
    expect(classifyAircraftSize('C172')).toBe('light');
    expect(classifyAircraftSize('EC45')).toBe('helicopter');
    expect(classifyAircraftSize(undefined, 'A7')).toBe('helicopter');
    expect(classifyAircraftSize(undefined, 'A5')).toBe('heavy');
    expect(classifyAircraftSize(undefined, undefined, 8)).toBe('helicopter');
  });

  it('serves airport bbox, search, and arrivals/departures board endpoints', async () => {
    const bboxRes = await fetch(`${baseUrl}/api/airports/bbox?minLat=45.0&maxLat=46.0&minLon=8.5&maxLon=9.8`);
    expect(bboxRes.status).toBe(200);
    const bboxData = (await bboxRes.json()) as { airports: Array<{ iata: string }> };
    expect(bboxData.airports.some((a) => a.iata === 'MXP')).toBe(true);
    expect(bboxData.airports.some((a) => a.iata === 'LIN')).toBe(true);

    const searchRes = await fetch(`${baseUrl}/api/airports/search?q=Malpensa`);
    expect(searchRes.status).toBe(200);
    const searchData = (await searchRes.json()) as { airports: Array<{ iata: string }> };
    expect(searchData.airports[0]?.iata).toBe('MXP');

    const boardRes = await fetch(`${baseUrl}/api/airports/MXP/board`);
    expect(boardRes.status).toBe(200);
    const board = (await boardRes.json()) as {
      airport: { iata: string };
      arrivals: Array<{ callsign: string }>;
      departures: Array<{ callsign: string }>;
    };
    expect(board.airport.iata).toBe('MXP');
    expect(board.arrivals.some((f) => f.callsign === 'TST123A')).toBe(true);
    expect(board.departures.some((f) => f.callsign === 'TST456B')).toBe(true);

    const notFound = await fetch(`${baseUrl}/api/airports/ZZZ/board`);
    expect(notFound.status).toBe(404);
  });

  it('returns all previous and upcoming transit stops (>10) without truncation', async () => {
    const res = await fetch(`${baseUrl}/api/vehicles/${encodeURIComponent('milano-atm:M1-101')}/route`);
    expect(res.status).toBe(200);
    const route = (await res.json()) as VehicleRouteResponse;
    expect(route.previousStops.length).toBe(4);
    expect(route.upcomingStops.length).toBe(14);
  });
});
