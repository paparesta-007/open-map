import { describe, expect, it } from 'vitest';
import type { VehicleRecord } from '../types';
import {
  computeLongRangeOverlapScore,
  evaluateVehicleZoomVisibility,
  filterOverlappingLongRangeCandidates,
  isLongDistanceBusRecord,
  LONG_RANGE_CELL_PX,
} from '../utils/vehicleVisibility';

const flixBus: VehicleRecord = {
  id: 'bus-flix-412',
  type: 'bus',
  callsign: 'FlixBus 412',
  lat: 45.12,
  lon: 7.75,
  altitude: 0,
  speed: 25,
  heading: 90,
  updatedAt: Date.now(),
  meta: {
    operator: 'FlixBus',
    source: 'europa-flixbus',
    city: 'Europa Intercity',
    routeId: '412',
    isLongDistance: true,
  },
};

const labeledRegionalLongBus: VehicleRecord = {
  id: 'bus-cotral-long',
  type: 'bus',
  callsign: 'Cotral 104',
  lat: 42.1,
  lon: 12.7,
  altitude: 0,
  speed: 22,
  heading: 45,
  updatedAt: Date.now(),
  meta: {
    operator: 'Cotral',
    source: 'lazio-cotral',
    routeId: 'RM-RI',
    isLongDistance: true,
  },
};

const urbanBus: VehicleRecord = {
  id: 'bus-gtt-18',
  type: 'bus',
  callsign: 'GTT 18',
  lat: 45.07,
  lon: 7.68,
  altitude: 0,
  speed: 8,
  heading: 180,
  updatedAt: Date.now(),
  meta: {
    operator: 'GTT Torino',
    source: 'torino-gtt',
    routeId: '18',
  },
};

const expressTrain: VehicleRecord = {
  id: 'train-fr-9567',
  type: 'train',
  callsign: 'FR 9567',
  lat: 45.4859,
  lon: 9.2043,
  altitude: 0,
  speed: 55,
  heading: 90,
  updatedAt: Date.now(),
  meta: { operator: 'Trenitalia', routeId: 'FR 9567' },
};

const regionalTrain: VehicleRecord = {
  id: 'train-reg-2020',
  type: 'train',
  callsign: 'R 2020',
  lat: 45.486,
  lon: 9.2044,
  altitude: 0,
  speed: 0,
  heading: 90,
  updatedAt: Date.now(),
  meta: { operator: 'Trenord', routeId: 'R 2020' },
};

describe('Long-distance bus visibility across zoom altitudes & train overlap decluttering', () => {
  it('identifies long-distance buses by flag or intercity operator', () => {
    expect(isLongDistanceBusRecord(flixBus)).toBe(true);
    expect(isLongDistanceBusRecord(labeledRegionalLongBus)).toBe(true);
    expect(isLongDistanceBusRecord(urbanBus)).toBe(false);
  });

  it('shows long-distance buses as full icons at wide/regional zoom while rendering urban buses as dots', () => {
    for (const altitude of [500_000, 1_500_000]) {
      const flixVis = evaluateVehicleZoomVisibility({
        record: flixBus,
        altitude,
        hasPrimaryLongRange: true,
        hash: 10,
        isSelected: false,
        isHovered: false,
        isExplicitlyWhitelisted: false,
      });
      expect(flixVis.visible).toBe(true);
      expect(flixVis.showIcon).toBe(true);

      const longBusVis = evaluateVehicleZoomVisibility({
        record: labeledRegionalLongBus,
        altitude,
        hasPrimaryLongRange: true,
        hash: 20,
        isSelected: false,
        isHovered: false,
        isExplicitlyWhitelisted: false,
      });
      expect(longBusVis.visible).toBe(true);
      expect(longBusVis.showIcon).toBe(true);

      const urbanVis = evaluateVehicleZoomVisibility({
        record: urbanBus,
        altitude,
        hasPrimaryLongRange: true,
        hash: 30,
        isSelected: false,
        isHovered: false,
        isExplicitlyWhitelisted: false,
      });
      expect(urbanVis.visible).toBe(true);
      expect(urbanVis.showIcon).toBe(false);
    }
  });

  it('enables labels for long-distance buses below 150km altitude', () => {
    const labelVis = evaluateVehicleZoomVisibility({
      record: labeledRegionalLongBus,
      altitude: 120_000,
      hasPrimaryLongRange: true,
      hash: 20,
      isSelected: false,
      isHovered: false,
      isExplicitlyWhitelisted: false,
    });
    expect(labelVis.visible).toBe(true);
    expect(labelVis.wantsLongRangeLabel).toBe(true);
  });

  it('shows urban buses at city zoom (<= 22km)', () => {
    const urbanVis = evaluateVehicleZoomVisibility({
      record: urbanBus,
      altitude: 15_000,
      hasPrimaryLongRange: true,
      hash: 30,
      isSelected: false,
      isHovered: false,
      isExplicitlyWhitelisted: false,
    });
    expect(urbanVis.visible).toBe(true);
    expect(urbanVis.showIcon).toBe(true);
  });

  it('discards overlapping train icons even across grid cell boundaries, keeping express/moving train', () => {
    const expressScore = computeLongRangeOverlapScore({
      record: expressTrain,
      isLongDistanceBus: false,
      hash: 12,
      isSelected: false,
      isHovered: false,
      isExplicitlyWhitelisted: false,
    });
    const regionalScore = computeLongRangeOverlapScore({
      record: regionalTrain,
      isLongDistanceBus: false,
      hash: 85,
      isSelected: false,
      isHovered: false,
      isExplicitlyWhitelisted: false,
    });

    // Place regional at x=25 and express at x=27 (different 26px grid cells, only 2px apart!)
    const kept = filterOverlappingLongRangeCandidates(
      [
        { x: 25, y: 100, score: regionalScore, isPinned: false, feature: regionalTrain.id },
        { x: 27, y: 100, score: expressScore, isPinned: false, feature: expressTrain.id },
        { x: 120, y: 100, score: regionalScore, isPinned: false, feature: 'far-train' },
      ],
      LONG_RANGE_CELL_PX,
    );

    expect(kept.map((c) => c.feature)).toEqual([expressTrain.id, 'far-train']);
  });
});
