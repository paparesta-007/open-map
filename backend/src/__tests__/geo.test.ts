import { describe, expect, it } from 'vitest';
import {
  clamp,
  computeBearingDegrees,
  haversineDistanceMeters,
  isInLonRange,
  normalizeHeading,
  normalizeLon,
} from '../utils/geo.js';

describe('geo utilities', () => {
  it('clamps numeric ranges accurately', () => {
    expect(clamp(120, -90, 90)).toBe(90);
    expect(clamp(-120, -90, 90)).toBe(-90);
    expect(clamp(45.07, -90, 90)).toBe(45.07);
  });

  it('normalizes longitudes into [-180, 180]', () => {
    expect(normalizeLon(0)).toBe(0);
    expect(normalizeLon(180)).toBe(180);
    expect(normalizeLon(-180)).toBe(-180);
    expect(normalizeLon(190)).toBeCloseTo(-170, 5);
    expect(normalizeLon(-190)).toBeCloseTo(170, 5);
    expect(normalizeLon(540)).toBe(180);
  });

  it('normalizes headings into [0, 360)', () => {
    expect(normalizeHeading(0)).toBe(0);
    expect(normalizeHeading(360)).toBe(0);
    expect(normalizeHeading(-45)).toBe(315);
    expect(normalizeHeading(450)).toBe(90);
  });

  it('handles anti-meridian longitude range checks', () => {
    expect(isInLonRange(12.5, 6.0, 19.0)).toBe(true);
    expect(isInLonRange(2.0, 6.0, 19.0)).toBe(false);
    // Anti-meridian crossing: 170°E to 170°W (-170°)
    expect(isInLonRange(175, 170, -170)).toBe(true);
    expect(isInLonRange(-175, 170, -170)).toBe(true);
    expect(isInLonRange(0, 170, -170)).toBe(false);
  });

  it('computes accurate Haversine distance between Torino and Milano', () => {
    // Torino (45.0703, 7.6869) -> Milano (45.4642, 9.1900) ~ 125.5 km
    const dist = haversineDistanceMeters(45.0703, 7.6869, 45.4642, 9.19);
    expect(dist).toBeGreaterThan(124_000);
    expect(dist).toBeLessThan(127_000);
  });

  it('computes cardinal bearings accurately', () => {
    expect(computeBearingDegrees(45.0, 7.0, 46.0, 7.0)).toBeCloseTo(0, 0);
    expect(computeBearingDegrees(45.0, 7.0, 45.0, 8.0)).toBeCloseTo(90, 0);
    expect(computeBearingDegrees(45.0, 7.0, 44.0, 7.0)).toBeCloseTo(180, 0);
    expect(computeBearingDegrees(45.0, 7.0, 45.0, 6.0)).toBeCloseTo(270, 0);
  });
});
