import { describe, expect, it, vi } from 'vitest';
import { RouteGeometryService } from '../services/routeGeometryService.js';
import { buildCompactGtfsIndex } from '../utils/gtfsParser.js';

describe('RouteGeometryService & GTFS shortName index', () => {
  it('snaps bus/tram stops to real roads via OSRM and caches result', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        code: 'Ok',
        routes: [
          {
            geometry: {
              coordinates: [
                [7.6788, 45.0625],
                [7.6795, 45.0631],
                [7.681, 45.065],
              ],
            },
          },
        ],
      }),
    });

    const svc = new RouteGeometryService({ fetchFn: fetchMock as unknown as typeof fetch });
    const stops = [
      { lat: 45.0625, lon: 7.6788 },
      { lat: 45.065, lon: 7.681 },
    ];

    const first = await svc.snapStopsToNetwork('gtt:line:4', 'tram', stops);
    expect(first).toEqual([
      [45.0625, 7.6788],
      [45.0631, 7.6795],
      [45.065, 7.681],
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('router.project-osrm.org/route/v1/driving/');

    // Cached call avoids duplicate HTTP request
    const second = await svc.snapStopsToNetwork('gtt:line:4', 'tram', stops);
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('snaps train stops to OSM railway tracks and falls back segment-by-segment on NoRoute', async () => {
    let calls = 0;
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      calls++;
      // First full-route attempt fails with NoRoute
      if (calls === 1) {
        expect(url).toContain('signal.eu.org/osm/eu/route/v1/train/');
        expect(url).toContain('radiuses=5000');
        return {
          ok: true,
          json: async () => ({ code: 'NoRoute' }),
        };
      }
      // Segment 1-2 succeeds
      if (calls === 2) {
        return {
          ok: true,
          json: async () => ({
            code: 'Ok',
            routes: [
              {
                geometry: {
                  coordinates: [
                    [7.678, 45.062],
                    [7.9, 45.2],
                    [8.615, 45.448],
                  ],
                },
              },
            ],
          }),
        };
      }
      // Segment 2-3 returns HTTP error -> direct point fallback for just this hop
      return { ok: false, json: async () => ({}) };
    });

    const svc = new RouteGeometryService({ fetchFn: fetchMock as unknown as typeof fetch });
    const result = await svc.snapStopsToNetwork('trenitalia:REG201', 'train', [
      { lat: 45.062, lon: 7.678 },
      { lat: 45.448, lon: 8.615 },
      { lat: 45.485, lon: 9.204 },
    ]);

    expect(calls).toBe(3);
    expect(result).toEqual([
      [45.062, 7.678],
      [45.2, 7.9],
      [45.448, 8.615],
      [45.485, 9.204],
    ]);
  });

  it('falls back to straight stops when disabled or non-ground vehicle', async () => {
    const svc = new RouteGeometryService({ enabled: false });
    const pts = await svc.snapStopsToNetwork('off', 'bus', [
      { lat: 45.0, lon: 7.6 },
      { lat: 45.1, lon: 7.7 },
    ]);
    expect(pts).toEqual([
      [45.0, 7.6],
      [45.1, 7.7],
    ]);
  });

  it('indexes shortName fallback keys in gtfsParser when GTFS-RT route_id differs from route_id', () => {
    const idx = buildCompactGtfsIndex(
      new Map([
        ['routes.txt', 'route_id,route_short_name,route_long_name\nR_INTERNAL_1,4,Drosso - Falchera\n'],
        ['stops.txt', 'stop_id,stop_name,stop_lat,stop_lon\nS1,Stop 1,45.0,7.6\n'],
        ['trips.txt', 'route_id,service_id,trip_id,trip_headsign,direction_id,shape_id\nR_INTERNAL_1,W,T1,FALCHERA,0,SH_4\n'],
        ['shapes.txt', 'shape_id,shape_pt_lat,shape_pt_lon,shape_pt_sequence\nSH_4,45.0,7.6,1\nSH_4,45.1,7.7,2\n'],
      ]),
    );

    expect(idx.routeFallbackTrips.get('sn:4:0')?.shapeId).toBe('SH_4');
    expect(idx.routeFallbackTrips.get('sn:4')?.shapeId).toBe('SH_4');
  });

  it('supports allowSegmentedFallback=false and immediate getCachedShape lookups', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: 'NoRoute' }),
    });

    const svc = new RouteGeometryService({ fetchFn: fetchMock as unknown as typeof fetch });
    const stops = [
      { lat: 45.062, lon: 7.678 },
      { lat: 45.233, lon: 7.601 },
    ];

    expect(svc.getCachedShape('station:fast')).toBeUndefined();
    const fallback = await svc.snapStopsToNetwork('station:fast', 'train', stops, {
      allowSegmentedFallback: false,
      timeoutMs: 900,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fallback).toEqual([
      [45.062, 7.678],
      [45.233, 7.601],
    ]);
  });
});
