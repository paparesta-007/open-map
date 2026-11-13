import { describe, expect, it } from 'vitest';
import type maplibregl from 'maplibre-gl';
import {
  altitudeMetersToZoom,
  computeCameraBounds,
  zoomToAltitudeMeters,
} from '../utils/cameraBounds';

function createMockMap(opts: {
  lat: number;
  lon: number;
  zoom: number;
  bounds?: { south: number; north: number; west: number; east: number } | null;
}): maplibregl.Map {
  return {
    getCenter: () => ({ lat: opts.lat, lng: opts.lon }),
    getZoom: () => opts.zoom,
    getBounds: () =>
      opts.bounds
        ? {
            getSouth: () => opts.bounds!.south,
            getNorth: () => opts.bounds!.north,
            getWest: () => opts.bounds!.west,
            getEast: () => opts.bounds!.east,
          }
        : undefined,
  } as unknown as maplibregl.Map;
}

describe('computeCameraBounds (MapLibre)', () => {
  it('maps altitude <-> zoom consistently for planetary, national, and street views', () => {
    const zWorld = altitudeMetersToZoom(16_000_000, 30);
    expect(zWorld).toBeLessThan(2.5);
    expect(zoomToAltitudeMeters(zWorld, 30)).toBeGreaterThan(10_000_000);

    const zStreet = altitudeMetersToZoom(2_500, 45.07);
    expect(zStreet).toBeGreaterThan(13);
    expect(zoomToAltitudeMeters(zStreet, 45.07)).toBeCloseTo(2_500, -2);
  });

  it('returns global bounding box above 6,500 km equivalent altitude or zoom < 2.2', () => {
    const map = createMockMap({ lat: 45, lon: 9, zoom: 1.6 });
    const { bbox, altitude } = computeCameraBounds(map);

    expect(altitude).toBeGreaterThan(6_500_000);
    expect(bbox).toEqual({ minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 });
  });

  it('pads view bounds by 20% so high-altitude aircraft near edges stay visible', () => {
    const map = createMockMap({
      lat: 45.07,
      lon: 7.68,
      zoom: 10.5,
      bounds: { south: 44.8, north: 45.3, west: 7.3, east: 8.0 },
    });
    const { bbox } = computeCameraBounds(map);

    expect(bbox.minLat).toBeLessThan(44.8 - 0.4);
    expect(bbox.maxLat).toBeGreaterThan(45.3 + 0.4);
    expect(bbox.minLon).toBeLessThan(7.3 - 0.5);
    expect(bbox.maxLon).toBeGreaterThan(8.0 + 0.5);
  });
});
