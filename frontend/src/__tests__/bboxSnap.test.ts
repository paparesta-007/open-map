import { describe, expect, it } from 'vitest';
import { snapBBoxToGrid } from '../utils/bboxSnap';

describe('snapBBoxToGrid (C2 adaptive BBox caching)', () => {
  it('always snaps outward so the visible viewport is 100% contained (zero clipping)', () => {
    const boxes = [
      { minLat: 45.0612, maxLat: 45.0834, minLon: 7.6611, maxLon: 7.6943 },
      { minLat: 41.8511, maxLat: 41.9789, minLon: 12.4122, maxLon: 12.5678 },
      { minLat: 44.1234, maxLat: 44.7654, minLon: 11.0123, maxLon: 11.6543 },
      { minLat: 43.1, maxLat: 45.2, minLon: 9.1, maxLon: 11.4 },
      { minLat: 36.1, maxLat: 46.8, minLon: 6.7, maxLon: 18.4 },
    ];
    for (const b of boxes) {
      const s = snapBBoxToGrid(b);
      expect(s.bbox.minLat).toBeLessThanOrEqual(b.minLat);
      expect(s.bbox.maxLat).toBeGreaterThanOrEqual(b.maxLat);
      expect(s.bbox.minLon).toBeLessThanOrEqual(b.minLon);
      expect(s.bbox.maxLon).toBeGreaterThanOrEqual(b.maxLon);
    }
  });

  it('uses adaptive grid step sizes based on viewport span and clamps world bounds', () => {
    expect(snapBBoxToGrid({ minLat: 45.06, maxLat: 45.08, minLon: 7.66, maxLon: 7.69 }).step).toBe(0.02);
    expect(snapBBoxToGrid({ minLat: 45.0, maxLat: 45.15, minLon: 7.6, maxLon: 7.75 }).step).toBe(0.05);
    expect(snapBBoxToGrid({ minLat: 45.0, maxLat: 45.5, minLon: 7.5, maxLon: 8.0 }).step).toBe(0.1);
    expect(snapBBoxToGrid({ minLat: 44.0, maxLat: 45.5, minLon: 7.0, maxLon: 8.5 }).step).toBe(0.25);
    expect(snapBBoxToGrid({ minLat: 36.0, maxLat: 47.0, minLon: 6.0, maxLon: 18.0 }).step).toBe(0.5);

    const pole = snapBBoxToGrid({ minLat: -90.5, maxLat: 90.5, minLon: -181, maxLon: 181 });
    expect(pole.bbox.minLat).toBe(-90);
    expect(pole.bbox.maxLat).toBe(90);
    expect(pole.bbox.minLon).toBe(-180);
    expect(pole.bbox.maxLon).toBe(180);
  });

  it('achieves high cache hit rate (>75%) across micro-panning sequences', () => {
    const uniqueKeys = new Set<string>();
    const total = 40;
    for (let i = 0; i < total; i++) {
      // Simulate gentle 0.0005 deg (~55m) urban map pan steps
      const dx = i * 0.0005;
      const dy = i * 0.0004;
      const s = snapBBoxToGrid({
        minLat: 45.061 + dy,
        maxLat: 45.101 + dy,
        minLon: 7.661 + dx,
        maxLon: 7.701 + dx,
      });
      uniqueKeys.add(s.key);
    }
    const hitRate = 1 - uniqueKeys.size / total;
    expect(hitRate).toBeGreaterThanOrEqual(0.75);
  });
});
