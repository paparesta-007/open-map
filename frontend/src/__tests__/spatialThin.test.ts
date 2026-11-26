import { describe, expect, it } from 'vitest';
import {
  buildFeatureSignature,
  gridSizeDegForAltitude,
  spatialThinByAltitude,
} from '../utils/spatialThin';

describe('spatialThin utilities', () => {
  it('increases grid size cleanly at higher camera altitudes', () => {
    expect(gridSizeDegForAltitude(150_000)).toBeGreaterThan(gridSizeDegForAltitude(20_000));
    expect(gridSizeDegForAltitude(20_000)).toBeGreaterThan(gridSizeDegForAltitude(2_000));
  });

  it('keeps one representative per grid bucket while preserving selectedId and honoring maxItems', () => {
    const points = [
      { id: 'a1', lat: 45.0701, lon: 7.6801 },
      { id: 'a2', lat: 45.0702, lon: 7.6802 }, // same tight cell as a1
      { id: 'b1', lat: 45.1200, lon: 7.7300 }, // distinct cell
      { id: 'c1', lat: 45.2200, lon: 7.8300 }, // distinct cell
    ];

    const thinned = spatialThinByAltitude(points, 10_000, {
      selectedId: 'a2',
      maxItems: 2,
    });
    expect(thinned).toHaveLength(2);
    expect(thinned[0].id).toBe('a2');
  });

  it('produces deterministic signatures for identical lists and detects edits', () => {
    const items = [{ id: '1' }, { id: '2' }, { id: '3' }];
    const s1 = buildFeatureSignature(items, 'sel=1');
    const s2 = buildFeatureSignature(items, 'sel=1');
    const s3 = buildFeatureSignature(items, 'sel=2');
    expect(s1).toBe(s2);
    expect(s1).not.toBe(s3);
  });
});
