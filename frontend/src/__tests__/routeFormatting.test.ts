import { describe, expect, it } from 'vitest';
import {
  formatClockTime,
  formatCompactMinutes,
  formatDelayBadge,
  formatDelayStatus,
  formatEtaLabel,
  sortTripOptions,
  splitRouteAtVehicle,
} from '../utils/routeFormatting';

describe('routeFormatting & polyline splitting', () => {
  it('formats delay badges cleanly', () => {
    expect(formatDelayBadge(undefined)).toBeNull();
    expect(formatDelayBadge(20)).toEqual({ label: 'In orario', tone: 'ontime' });
    expect(formatDelayBadge(185)).toEqual({ label: '+3 min ritardo', tone: 'late' });
    expect(formatDelayBadge(-125)).toEqual({ label: '-2 min anticipo', tone: 'early' });
    expect(formatDelayBadge(undefined, true)).toEqual({ label: 'Annullato', tone: 'cancelled' });
    expect(formatDelayStatus(undefined)).toEqual({ label: 'Orario programmato', tone: 'unknown' });
    expect(formatDelayStatus(undefined, false, { isScheduled: true })).toEqual({
      label: 'Orario programmato',
      tone: 'scheduled',
    });
    expect(formatDelayStatus(undefined, false, { hasLivePosition: true })).toEqual({
      label: 'Posizione live · Orario programmato',
      tone: 'scheduled',
    });
    expect(formatDelayStatus(120, true)).toEqual({ label: 'Annullato', tone: 'cancelled' });
    expect(formatClockTime(undefined)).toBeNull();
    expect(formatClockTime(1_700_000_000_000)).toMatch(/^\d{2}:\d{2}$/);
  });

  it('formats ETA relative labels in Italian', () => {
    const now = 1_700_000_000_000;
    expect(formatEtaLabel(now + 20_000, now)).toBe('In arrivo');
    expect(formatEtaLabel(now + 4 * 60_000, now)).toBe('tra 4 min');
    expect(formatEtaLabel(now - 120_000, now)).toBeNull();
    expect(formatCompactMinutes(now + 20_000, now)).toBe('Ora');
    expect(formatCompactMinutes(now + 4 * 60_000, now)).toBe('4 min');
    expect(formatCompactMinutes(now - 120_000, now)).toBeNull();
  });

  it('splits a route shape at the live vehicle position into passed and remaining segments', () => {
    const shape: Array<[number, number]> = [
      [45.01, 7.63],
      [45.04, 7.66],
      [45.07, 7.68],
      [45.10, 7.70],
    ];

    const { passed, remaining } = splitRouteAtVehicle(shape, 45.0702, 7.6801);
    expect(passed.length).toBeGreaterThanOrEqual(2);
    expect(remaining.length).toBeGreaterThanOrEqual(2);
    expect(remaining[0]).toEqual([45.0702, 7.6801]);
    expect(remaining[remaining.length - 1]).toEqual([45.10, 7.70]);
  });

  it('keeps full shape intact if vehicle is far from static polyline', () => {
    const shape: Array<[number, number]> = [
      [45.01, 7.63],
      [45.10, 7.70],
    ];
    const { passed, remaining } = splitRouteAtVehicle(shape, 41.9, 12.5);
    expect(passed).toEqual([]);
    expect(remaining).toEqual(shape);
  });

  it('sorts trip options chronologically by departureMs when sortBy is departure', () => {
    const base = 1_700_000_000_000;
    const options = [
      { id: 'fast-late', modeSummary: 'train', departureMs: base + 50 * 60_000, totalDurationSec: 3 * 3600 + 59 * 60, transfers: 1 },
      { id: 'slow-early', modeSummary: 'train', departureMs: base, totalDurationSec: 4 * 3600 + 18 * 60, transfers: 1 },
      { id: 'bike-early', modeSummary: 'bike', departureMs: base - 10 * 60_000, totalDurationSec: 5 * 3600, transfers: 0 },
      { id: 'tie-longer', modeSummary: 'train', departureMs: base, totalDurationSec: 4 * 3600 + 41 * 60, transfers: 1 },
    ];

    const sortedDeparture = sortTripOptions(options, 'departure', 'all');
    expect(sortedDeparture.map((o) => o.id)).toEqual([
      'slow-early',
      'tie-longer',
      'fast-late',
      'bike-early',
    ]);

    const sortedFastest = sortTripOptions(options, 'fastest', 'all');
    expect(sortedFastest.map((o) => o.id)).toEqual([
      'fast-late',
      'slow-early',
      'tie-longer',
      'bike-early',
    ]);
  });
});
