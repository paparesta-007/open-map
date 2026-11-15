import { describe, expect, it } from 'vitest';
import {
  advanceAlongSimPath,
  compileSimRoutePath,
  projectPointOntoSimPath,
  resolveLiveSimSpeedMs,
  SimRouteCache,
} from '../utils/liveSimulation';
import type { VehicleRecord } from '../types';

function makeBus(overrides?: Partial<VehicleRecord>): VehicleRecord {
  return {
    id: 'gtt:9315',
    type: 'bus',
    callsign: 'Linea 2',
    lat: 45.07,
    lon: 7.68,
    altitude: 0,
    speed: 0,
    heading: 0,
    updatedAt: Date.now(),
    meta: { source: 'torino-gtt', operator: 'GTT', routeId: '2' },
    ...overrides,
  };
}

describe('liveSimulation', () => {
  it('advances a vehicle along a curved road/exit polyline and updates heading at the turn', () => {
    // Northbound ~500m then turns East ~500m (simulating highway + exit ramp)
    const path = compileSimRoutePath([
      [45.07, 7.68],
      [45.0745, 7.68],
      [45.0745, 7.6863],
    ]);
    expect(path).not.toBeNull();
    const proj = projectPointOntoSimPath(path!, 45.0718, 7.68, 0);
    expect(proj.crossTrackMeters).toBeLessThan(2);

    // Move ~450m forward so it rounds the corner onto the East exit ramp
    const moved = advanceAlongSimPath(path!, proj.distAlongMeters, 450);
    expect(moved.reachedEnd).toBe(false);
    expect(moved.lat).toBeCloseTo(45.0745, 3);
    expect(moved.lon).toBeGreaterThan(7.6805);
    expect(moved.heading).toBeGreaterThan(75);
    expect(moved.heading).toBeLessThan(105);
  });

  it('uses observed GPS displacement speed when live feed omits speed=0 (e.g. GTT / Trenitalia)', () => {
    const bus = makeBus({ speed: 0 });
    // Midday off-peak test timestamp (15:00 UTC = 0.92x traffic)
    const fixedTime = new Date('2026-11-15T15:00:00Z').getTime();
    const res = resolveLiveSimSpeedMs({
      record: bus,
      observedSpeedMs: 11.5,
      simDtSec: 4,
      nowEpochMs: fixedTime,
    });
    expect(res.speedMs).toBeGreaterThan(8);
    expect(res.speedMs).toBeLessThan(12);
    expect(res.maxHorizonSec).toBe(28);
  });

  it('dwells with speed=0 when within 12 meters of upcoming stop during active arrival window', () => {
    const bus = makeBus({ speed: 10 });
    const now = 1_700_000_000_000;
    const res = resolveLiveSimSpeedMs({
      record: bus,
      observedSpeedMs: 10,
      simDtSec: 2,
      distToNextStopMeters: 8,
      nextStopEtaMs: now + 5_000,
      nowEpochMs: now,
    });
    expect(res.speedMs).toBe(0);
  });

  it('caps FlixBus/coach motorway horizon higher than urban bus', () => {
    const flix = makeBus({
      speed: 26,
      meta: { source: 'europa-flixbus', operator: 'FlixBus', routeId: 'N401' },
    });
    const res = resolveLiveSimSpeedMs({
      record: flix,
      observedSpeedMs: 26,
      simDtSec: 5,
    });
    expect(res.speedMs).toBeCloseTo(26, 1);
    expect(res.maxHorizonSec).toBe(55);
  });

  it('bounds SimRouteCache LRU capacity to avoid unbounded memory growth', () => {
    const cache = new SimRouteCache();
    for (let i = 0; i < 310; i++) {
      cache.setPath(`k:${i}`, [
        [45.0 + i * 0.001, 7.68],
        [45.01 + i * 0.001, 7.69],
      ]);
    }
    // Oldest entries should have been evicted while newest entries remain
    expect(cache.get('k:0')).toBeUndefined();
    expect(cache.get('k:309')).toBeDefined();
    cache.abortAndClear();
    expect(cache.get('k:309')).toBeUndefined();
  });
});
