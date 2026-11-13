import { describe, expect, it } from 'vitest';
import {
  buildOrientedBoxRing,
  buildVehicle3dFeatures,
  isWithinViewportBounds,
  supports3dExtrusionModel,
} from '../utils/vehicle3dGeometry';

describe('vehicle3dGeometry', () => {
  it('excludes underground metro systems from 3D surface extrusions', () => {
    expect(supports3dExtrusionModel('metro')).toBe(false);
    expect(supports3dExtrusionModel('aircraft')).toBe(false);
    expect(supports3dExtrusionModel('ship')).toBe(false);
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
  });

  it('builds a sculpted multi-tier 4-car 3D train (undercarriage, chamfered loco cab, 3 coaches, roof pods)', () => {
    const features = buildVehicle3dFeatures({
      id: 'trenitalia:REG:3248',
      type: 'train',
      lat: 45.062,
      lon: 7.679,
      heading: 35,
      isSelected: false,
      isHovered: false,
    });

    expect(features).toHaveLength(4);
    for (const f of features) {
      expect(f.properties?.pickId).toBe('trenitalia:REG:3248');
    }
    expect(features[1].geometry.type).toBe('Polygon');
    expect(features[2].geometry.type).toBe('MultiPolygon');
    if (features[2].geometry.type === 'MultiPolygon') {
      expect(features[2].geometry.coordinates).toHaveLength(3);
    }
    expect(features[3].properties?.baseHeight).toBe(3.6);
    expect(features[3].properties?.height).toBeGreaterThan(4);
  });

  it('builds articulated multi-tier 3D tram cars and chamfered bus coach with HVAC roof', () => {
    const tramFeatures = buildVehicle3dFeatures({
      id: 'torino-gtt:4:101',
      type: 'tram',
      lat: 45.062,
      lon: 7.679,
      heading: 90,
      isSelected: false,
      isHovered: false,
    });
    expect(tramFeatures).toHaveLength(3);
    expect(tramFeatures[1].geometry.type).toBe('MultiPolygon');
    if (tramFeatures[1].geometry.type === 'MultiPolygon') {
      expect(tramFeatures[1].geometry.coordinates).toHaveLength(2);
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
    expect(busFeatures).toHaveLength(3);
    expect(busFeatures[1].geometry.type).toBe('Polygon');
    expect(busFeatures[2].properties?.baseHeight).toBeGreaterThan(2.5);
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
});
