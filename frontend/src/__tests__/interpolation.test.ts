import { describe, expect, it } from 'vitest';
import {
  computeSmoothDecay,
  extrapolatePosition,
  formatCardinalDirection,
  lerpHeadingDegrees,
} from '../utils/interpolation';

describe('interpolation & Dead Reckoning math', () => {
  it('returns identical position when stationary or dt <= 0', () => {
    expect(extrapolatePosition(45.07, 7.68, 0, 90, 5)).toEqual({ lat: 45.07, lon: 7.68 });
    expect(extrapolatePosition(45.07, 7.68, 100, 90, 0)).toEqual({ lat: 45.07, lon: 7.68 });
  });

  it('extrapolates Northbound movement accurately (~1 km at 100 m/s over 10s)', () => {
    const next = extrapolatePosition(45.0, 7.0, 100, 0, 10);
    expect(next.lon).toBeCloseTo(7.0, 5);
    expect(next.lat).toBeGreaterThan(45.0085);
    expect(next.lat).toBeLessThan(45.0095);
  });

  it('caps maximum Dead Reckoning horizon so stale vehicles do not fly off indefinitely', () => {
    const at18s = extrapolatePosition(45.0, 7.0, 200, 0, 18);
    const at600s = extrapolatePosition(45.0, 7.0, 200, 0, 600);
    expect(at600s.lat).toBeCloseTo(at18s.lat, 6);
  });

  it('interpolates headings along the shortest arc across 0°/360°', () => {
    expect(lerpHeadingDegrees(350, 10, 0.5)).toBeCloseTo(0, 5);
    expect(lerpHeadingDegrees(10, 350, 0.5)).toBeCloseTo(0, 5);
    expect(lerpHeadingDegrees(90, 180, 0.5)).toBeCloseTo(135, 5);
  });

  it('computes smooth cubic decay from 1 to 0', () => {
    expect(computeSmoothDecay(0, 800)).toBe(1);
    expect(computeSmoothDecay(400, 800)).toBeCloseTo(0.125, 5);
    expect(computeSmoothDecay(800, 800)).toBe(0);
    expect(computeSmoothDecay(1200, 800)).toBe(0);
  });

  it('formats Italian cardinal directions', () => {
    expect(formatCardinalDirection(0)).toBe('N');
    expect(formatCardinalDirection(90)).toBe('E');
    expect(formatCardinalDirection(225)).toBe('SO');
    expect(formatCardinalDirection(315)).toBe('NO');
  });
});
