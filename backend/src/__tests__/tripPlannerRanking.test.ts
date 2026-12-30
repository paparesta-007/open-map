import { describe, expect, it } from 'vitest';
import {
  computeAvailableModes,
  enrichTripOptions,
  rankAndFilterTripOptions,
} from '../services/tripPlannerService.js';
import type { TripOption } from '../types.js';

function makeOption(overrides: Partial<TripOption>): TripOption {
  const now = 1_760_000_000_000;
  return {
    id: 'opt',
    modeSummary: 'transit',
    title: 'Linea 4',
    subtitle: 'Fermata A → Fermata B',
    totalDurationSec: 1200,
    totalDistanceMeters: 5000,
    walkingDistanceMeters: 200,
    transfers: 0,
    departureMs: now,
    arrivalMs: now + 1200 * 1000,
    estimatedCostEur: 2,
    co2Grams: 180,
    hasLiveData: true,
    tags: ['live'],
    legs: [
      {
        mode: 'transit',
        fromName: 'Fermata A',
        toName: 'Fermata B',
        fromLat: 45.07,
        fromLon: 7.68,
        toLat: 45.06,
        toLon: 7.67,
        distanceMeters: 4800,
        durationSec: 1000,
        departureMs: now + 120_000,
        arrivalMs: now + 1120_000,
        shape: [[45.07, 7.68], [45.06, 7.67]],
        isLive: true,
        vehicleId: 'torino-gtt:123',
        canInspectLive: true,
      },
    ],
    ...overrides,
  };
}

describe('tripPlannerService backend ranking & assurance', () => {
  it('prefers assured option over slightly faster tight/at-risk connection for recommended & safest', () => {
    const now = 1_760_000_000_000;
    const riskyFast = makeOption({
      id: 'risky-fast',
      totalDurationSec: 1000, // ~16.5m
      transfers: 1,
      coincidenceSummary: {
        status: 'at_risk',
        headline: 'Cambio al limite (1 min)',
        transfers: [
          {
            fromLine: '4',
            toLine: 'REG',
            stopName: 'Porta Nuova',
            scheduledMarginSec: 120,
            liveMarginSec: 60,
            walkSec: 60,
            status: 'at_risk',
          },
        ],
      },
    });

    const assuredSlightlySlower = makeOption({
      id: 'assured-safe',
      totalDurationSec: 1320, // 22m
      transfers: 1,
      coincidenceSummary: {
        status: 'safe',
        headline: 'Cambio comodo (9 min)',
        transfers: [
          {
            fromLine: '15',
            toLine: 'REG',
            stopName: 'Porta Nuova',
            scheduledMarginSec: 540,
            liveMarginSec: 540,
            walkSec: 60,
            status: 'safe',
          },
        ],
      },
    });

    const { options, recommendedOptionId } = enrichTripOptions([riskyFast, assuredSlightlySlower]);
    expect(recommendedOptionId).toBe('assured-safe');

    const safeOpt = options.find((o) => o.id === 'assured-safe')!;
    const riskyOpt = options.find((o) => o.id === 'risky-fast')!;
    expect(safeOpt.safetyLevel).toBe('assured');
    expect(safeOpt.safetyBadge).toContain('Sicuro');
    expect(safeOpt.tags).toContain('safest');
    expect(riskyOpt.safetyLevel).toBe('at_risk');
    expect((safeOpt.reliabilityPct ?? 0)).toBeGreaterThan(riskyOpt.reliabilityPct ?? 0);

    const bySafest = rankAndFilterTripOptions(options, 'safest', 'all', recommendedOptionId);
    expect(bySafest[0].id).toBe('assured-safe');

    const byFastest = rankAndFilterTripOptions(options, 'fastest', 'all', recommendedOptionId);
    expect(byFastest[0].id).toBe('risky-fast');
  });

  it('computes backend mode tabs accurately', () => {
    const { options } = enrichTripOptions([
      makeOption({ id: 't1', modeSummary: 'transit' }),
      makeOption({ id: 'tr1', modeSummary: 'train' }),
      makeOption({ id: 'c1', modeSummary: 'car_park', transfers: 1 }),
      makeOption({ id: 'w1', modeSummary: 'walk', estimatedCostEur: 0, co2Grams: 0 }),
    ]);
    const tabs = computeAvailableModes(options);
    expect(tabs.map((t) => t.id)).toEqual(['all', 'transit', 'train', 'car', 'walk']);
    expect(tabs[0].count).toBe(4);
  });

  it('excludes Park & Ride and sharing+transit from transit/train, counts Park & Ride under car, and never lets them Pareto-prune pure transit', () => {
    const now = 1_760_000_000_000;
    const pureTransit = makeOption({
      id: 'transit-0-4-FlixBus',
      modeSummary: 'transit',
      departureMs: now,
      arrivalMs: now + 90 * 60_000,
      totalDurationSec: 90 * 60,
      walkingDistanceMeters: 800,
      transfers: 1,
      legs: [
        {
          mode: 'transit',
          vehicleType: 'tram',
          line: '4',
          fromName: 'A',
          toName: 'PN',
          fromLat: 45.07,
          fromLon: 7.68,
          toLat: 45.06,
          toLon: 7.67,
          distanceMeters: 2000,
          durationSec: 600,
          departureMs: now,
          arrivalMs: now + 600_000,
          shape: [],
        },
        {
          mode: 'transit',
          vehicleType: 'bus',
          line: 'FlixBus N424',
          operator: 'FlixBus',
          source: 'europa-flixbus',
          tripId: 'fx-1',
          fromName: 'PN',
          toName: 'Lampugnano',
          fromLat: 45.06,
          fromLon: 7.67,
          toLat: 45.48,
          toLon: 9.12,
          distanceMeters: 140_000,
          durationSec: 4200,
          departureMs: now + 900_000,
          arrivalMs: now + 5100_000,
          shape: [],
        },
      ],
    });

    const parkRide = makeOption({
      id: 'park-ride-pk1-transit-0-4-FlixBus',
      modeSummary: 'multimodal',
      departureMs: now + 12 * 60_000, // departs 12 min LATER on same FlixBus
      arrivalMs: now + 90 * 60_000,
      totalDurationSec: 78 * 60,
      walkingDistanceMeters: 200,
      transfers: 1,
      legs: [
        {
          mode: 'car',
          fromName: 'A',
          toName: 'BIXIO',
          fromLat: 45.07,
          fromLon: 7.68,
          toLat: 45.06,
          toLon: 7.67,
          distanceMeters: 2000,
          durationSec: 300,
          departureMs: now + 720_000,
          arrivalMs: now + 1020_000,
          shape: [],
        },
        pureTransit.legs[1],
      ],
    });

    const sharingTransit = makeOption({
      id: 'sharing-transit-s1-transit-0-4-FlixBus',
      modeSummary: 'multimodal',
      departureMs: now + 10 * 60_000,
      arrivalMs: now + 90 * 60_000,
      totalDurationSec: 80 * 60,
      walkingDistanceMeters: 150,
      transfers: 1,
      legs: [
        {
          mode: 'micromobility',
          operator: 'Lime',
          fromName: 'A',
          toName: 'PN',
          fromLat: 45.07,
          fromLon: 7.68,
          toLat: 45.06,
          toLon: 7.67,
          distanceMeters: 1500,
          durationSec: 300,
          departureMs: now + 600_000,
          arrivalMs: now + 900_000,
          shape: [],
        },
        pureTransit.legs[1],
      ],
    });

    const { options, recommendedOptionId } = enrichTripOptions([parkRide, sharingTransit, pureTransit]);
    expect(recommendedOptionId).toBe(pureTransit.id);

    const tabs = computeAvailableModes(options);
    expect(tabs.find((t) => t.id === 'transit')?.count).toBe(1);
    expect(tabs.find((t) => t.id === 'car')?.count).toBe(1);
    expect(tabs.find((t) => t.id === 'bike')?.count).toBe(1);

    const transitOnly = rankAndFilterTripOptions(options, 'recommended', 'transit', recommendedOptionId);
    expect(transitOnly.map((o) => o.id)).toEqual([pureTransit.id]);

    const carOnly = rankAndFilterTripOptions(options, 'recommended', 'car', recommendedOptionId);
    expect(carOnly.map((o) => o.id)).toEqual([parkRide.id]);

    const allMode = rankAndFilterTripOptions(options, 'recommended', 'all', recommendedOptionId);
    // Pure transit option must NOT be Pareto-pruned by Park & Ride or Sharing+Transit
    expect(allMode.some((o) => o.id === pureTransit.id)).toBe(true);
    expect(allMode.some((o) => o.id === parkRide.id)).toBe(true);
    expect(allMode.some((o) => o.id === sharingTransit.id)).toBe(true);
  });
});
