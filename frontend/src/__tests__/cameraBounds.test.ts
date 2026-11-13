import { describe, expect, it } from 'vitest';
import * as Cesium from 'cesium';
import { computeCameraBounds } from '../utils/cameraBounds';

function createMockViewer(opts: {
  latDeg: number;
  lonDeg: number;
  height: number;
  rectDeg?: { south: number; north: number; west: number; east: number } | null;
}): Cesium.Viewer {
  const carto = Cesium.Cartographic.fromDegrees(opts.lonDeg, opts.latDeg, opts.height);
  const rect = opts.rectDeg
    ? Cesium.Rectangle.fromDegrees(
        opts.rectDeg.west,
        opts.rectDeg.south,
        opts.rectDeg.east,
        opts.rectDeg.north,
      )
    : undefined;

  return {
    camera: {
      positionCartographic: carto,
      computeViewRectangle: () => rect,
    },
    scene: {
      globe: {
        ellipsoid: Cesium.Ellipsoid.WGS84,
      },
    },
  } as unknown as Cesium.Viewer;
}

describe('computeCameraBounds', () => {
  it('returns global bounding box above 6,500 km orbital altitude', () => {
    const viewer = createMockViewer({ latDeg: 45, lonDeg: 9, height: 8_000_000 });
    const { bbox, altitude } = computeCameraBounds(viewer);

    expect(altitude).toBe(8_000_000);
    expect(bbox).toEqual({ minLat: -85, maxLat: 85, minLon: -180, maxLon: 180 });
  });

  it('pads normal view rectangle by 20% so high-altitude aircraft near edges stay visible', () => {
    const viewer = createMockViewer({
      latDeg: 45.07,
      lonDeg: 7.68,
      height: 25_000,
      rectDeg: { south: 44.8, north: 45.3, west: 7.3, east: 8.0 },
    });
    const { bbox } = computeCameraBounds(viewer);

    expect(bbox.minLat).toBeLessThan(44.8 - 0.4);
    expect(bbox.maxLat).toBeGreaterThan(45.3 + 0.4);
    expect(bbox.minLon).toBeLessThan(7.3 - 0.5);
    expect(bbox.maxLon).toBeGreaterThan(8.0 + 0.5);
  });

  it('computes a horizon-safe regional fallback box when camera is tilted and computeViewRectangle returns undefined', () => {
    const viewer = createMockViewer({
      latDeg: 45.07,
      lonDeg: 7.68,
      height: 15_000,
      rectDeg: null,
    });
    const { bbox } = computeCameraBounds(viewer);

    // Must NOT collapse to [-180, 180] global bbox; should stay centered around Torino
    expect(bbox.minLat).toBeCloseTo(45.07 - 1.2, 1);
    expect(bbox.maxLat).toBeCloseTo(45.07 + 1.2, 1);
    expect(bbox.minLon).toBeGreaterThan(5.0);
    expect(bbox.maxLon).toBeLessThan(10.5);
  });
});
