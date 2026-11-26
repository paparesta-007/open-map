import { describe, expect, it } from 'vitest';
import {
  buildOrientedBoxRing,
  buildVehicle3dFeatures,
  isWithinViewportBounds,
  sampleRouteCurveHeadings,
  stepArticulatedHeading,
  supports3dExtrusionModel,
} from '../utils/vehicle3dGeometry';

describe('vehicle3dGeometry', () => {
  it('excludes underground metro systems and aircraft from 3D surface extrusions while enabling ships', () => {
    expect(supports3dExtrusionModel('metro')).toBe(false);
    expect(supports3dExtrusionModel('aircraft')).toBe(false);
    expect(supports3dExtrusionModel('ship')).toBe(true);
    expect(supports3dExtrusionModel('train')).toBe(true);
    expect(supports3dExtrusionModel('tram')).toBe(true);
    expect(supports3dExtrusionModel('bus')).toBe(true);

    const metroFeatures = buildVehicle3dFeatures({
      id: 'torino-metro:M1:1',
      type: 'metro',
      lat: 45.063,
      lon: 7.678,
      heading: 0,
      isSelected: true,
      isHovered: false,
    });
    expect(metroFeatures).toHaveLength(0);

    const shipFeatures = buildVehicle3dFeatures({
      id: 'ship:248159000',
      type: 'ship',
      lat: 44.405,
      lon: 8.912,
      heading: 210,
      isSelected: true,
      isHovered: false,
    });
    expect(shipFeatures).toHaveLength(8);
    expect(shipFeatures[0].properties?.pickId).toBe('ship:248159000');
    expect(shipFeatures[7].properties?.height).toBeGreaterThan(7);
  });

  it('builds a sculpted multi-tier 8-car 3D train with panoramic glass and roof pods', () => {
    const features = buildVehicle3dFeatures({
      id: 'trenitalia:REG:3248',
      type: 'train',
      lat: 45.062,
      lon: 7.679,
      heading: 35,
      rearHeading: 25,
      isSelected: false,
      isHovered: false,
    });

    expect(features).toHaveLength(6);
    for (const f of features) {
      expect(f.properties?.pickId).toBe('trenitalia:REG:3248');
    }
    expect(features[1].geometry.type).toBe('Polygon');
    expect(features[2].geometry.type).toBe('MultiPolygon');
    if (features[2].geometry.type === 'MultiPolygon') {
      expect(features[2].geometry.coordinates).toHaveLength(7);
    }
    expect(features[3].properties?.color).toBe('#18181B');
    expect(features[5].properties?.baseHeight).toBe(3.35);
    expect(features[5].properties?.height).toBeGreaterThan(3.7);
  });

  it('builds articulated 2-car 3D tram with pivot joint & window ribbon, and sculpted 5-tier bus', () => {
    const tramFeatures = buildVehicle3dFeatures({
      id: 'torino-gtt:4:101',
      type: 'tram',
      lat: 45.062,
      lon: 7.679,
      heading: 120,
      rearHeading: 90,
      isSelected: false,
      isHovered: false,
    });
    expect(tramFeatures).toHaveLength(6);
    expect(tramFeatures[0].geometry.type).toBe('Polygon'); // center pivot turntable joint
    expect(tramFeatures[2].geometry.type).toBe('MultiPolygon');
    if (tramFeatures[2].geometry.type === 'MultiPolygon') {
      expect(tramFeatures[2].geometry.coordinates).toHaveLength(2);
      // Verify front car & rear car pivot outward around different angles when turning
      const frontTip = tramFeatures[2].geometry.coordinates[0][0][0];
      const rearTip = tramFeatures[2].geometry.coordinates[1][0][4];
      expect(frontTip).not.toEqual(rearTip);
    }

    const busFeatures = buildVehicle3dFeatures({
      id: 'torino-gtt:68:202',
      type: 'bus',
      lat: 45.062,
      lon: 7.679,
      heading: 180,
      isSelected: false,
      isHovered: false,
    });
    expect(busFeatures).toHaveLength(5);
    expect(busFeatures[1].geometry.type).toBe('Polygon');
    expect(busFeatures[2].properties?.color).toBe('#18181B');
    expect(busFeatures[4].properties?.baseHeight).toBeGreaterThan(2.8);
  });

  it('articulates rear car heading smoothly around curves and snaps to route polyline curves', () => {
    const nextRear = stepArticulatedHeading(0, 20, 4.0, 8.0, 22);
    expect(nextRear).toBeCloseTo(10, 1);

    // Turning past 90 deg clamps articulation hinge angle safely instead of jackknifing
    const clamped = stepArticulatedHeading(0, 90, 0, 8.0, 22);
    expect(clamped).toBeCloseTo(68, 1);

    // 90-degree corner road shape heading North then East
    const cornerShape: Array<[number, number]> = [
      [45.0, 7.6],
      [45.001, 7.6],
      [45.001, 7.601],
    ];
    const sampled = sampleRouteCurveHeadings(cornerShape, 45.001, 7.6, 12, 12);
    expect(sampled).not.toBeNull();
    expect(sampled!.frontHeading).toBeCloseTo(90, 0);
    expect(sampled!.rearHeading).toBeCloseTo(0, 0);

    // Rejects reversed route shapes (> 60° divergence) when headingHintDeg is provided
    const reversedShape: Array<[number, number]> = [
      [45.002, 7.6],
      [45.0, 7.6],
    ];
    expect(sampleRouteCurveHeadings(reversedShape, 45.001, 7.6, 18, 22, 0)).toBeNull();

    // Picks the forward-aligned segment on overlapping bidirectional shapes
    const bidirectionalShape: Array<[number, number]> = [
      [45.002, 7.6],
      [45.0, 7.6],
      [45.0, 7.6],
      [45.002, 7.6],
    ];
    const aligned = sampleRouteCurveHeadings(bidirectionalShape, 45.001, 7.6, 18, 22, 0);
    expect(aligned).not.toBeNull();
    expect(aligned!.frontHeading).toBeCloseTo(0, 0);
  });

  it('orients rectangular rings accurately along heading and filters viewport bounds', () => {
    // Heading north (0 deg): front edge (+10m) should have strictly greater latitude than center
    const northRing = buildOrientedBoxRing(45.0, 7.6, 0, 10, -10, 2);
    expect(northRing).toHaveLength(5);
    expect(northRing[0]).toEqual(northRing[4]);
    expect(northRing[0][1]).toBeGreaterThan(45.0);
    expect(northRing[2][1]).toBeLessThan(45.0);

    // Heading east (90 deg): front edge (+10m) should have strictly greater longitude than center
    const eastRing = buildOrientedBoxRing(45.0, 7.6, 90, 10, -10, 2);
    expect(eastRing[0][0]).toBeGreaterThan(7.6);
    expect(eastRing[2][0]).toBeLessThan(7.6);

    const bounds = {
      getWest: () => 7.5,
      getEast: () => 7.8,
      getSouth: () => 44.9,
      getNorth: () => 45.2,
    };
    expect(isWithinViewportBounds(45.05, 7.68, bounds)).toBe(true);
    expect(isWithinViewportBounds(45.5, 7.68, bounds)).toBe(false);
  });

  it('builds 3 distinct 3D ship models (small, yacht, large) and applies mainColor on trains & buses', () => {
    const smallShip = buildVehicle3dFeatures({
      id: 'ship:small',
      type: 'ship',
      lat: 44.4,
      lon: 8.9,
      heading: 0,
      isSelected: false,
      isHovered: false,
      shipSize: 'small',
    });
    const yachtShip = buildVehicle3dFeatures({
      id: 'ship:yacht',
      type: 'ship',
      lat: 44.4,
      lon: 8.9,
      heading: 0,
      isSelected: false,
      isHovered: false,
      shipSize: 'yacht',
    });
    const largeShip = buildVehicle3dFeatures({
      id: 'ship:large',
      type: 'ship',
      lat: 44.4,
      lon: 8.9,
      heading: 0,
      isSelected: false,
      isHovered: false,
      shipSize: 'large',
    });

    expect(smallShip).toHaveLength(7);
    expect(yachtShip).toHaveLength(8);
    expect(largeShip).toHaveLength(10);
    expect(largeShip[9].properties?.height).toBeGreaterThan(yachtShip[7].properties?.height as number);
    expect(yachtShip[7].properties?.height).toBeGreaterThan(smallShip[6].properties?.height as number);

    // Default train color is red (#991B1B unselected), not violet
    const defaultTrain = buildVehicle3dFeatures({
      id: 'train:default',
      type: 'train',
      lat: 45.0,
      lon: 7.6,
      heading: 0,
      isSelected: false,
      isHovered: false,
    });
    expect(defaultTrain[1].properties?.color).toBe('#991B1B');

    // Custom operator mainColor overrides train & bus body colors
    const customTrain = buildVehicle3dFeatures({
      id: 'train:trenord',
      type: 'train',
      lat: 45.0,
      lon: 7.6,
      heading: 0,
      isSelected: false,
      isHovered: false,
      mainColor: '#006B6B',
    });
    expect(customTrain[1].properties?.color).toBe('#006B6B');

    const flixBus = buildVehicle3dFeatures({
      id: 'bus:flixbus',
      type: 'bus',
      lat: 45.0,
      lon: 7.6,
      heading: 0,
      isSelected: false,
      isHovered: false,
      mainColor: '#73D700',
    });
    expect(flixBus[1].properties?.color).toBe('#73D700');
  });
});
