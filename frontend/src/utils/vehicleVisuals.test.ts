import { describe, expect, it } from 'vitest';
import { buildVehicleGlb } from './proceduralModels';
import {
  extractVehicleBadgeLabel,
  resolveIconVariant,
  type IconVariant,
} from './vehicleIcons';
import type { VehicleRecord } from '../types';

describe('proceduralModels', () => {
  const variants: IconVariant[] = [
    'aircraft',
    'aircraft_heavy',
    'aircraft_medium',
    'aircraft_regional',
    'aircraft_light',
    'helicopter',
    'train',
    'tram',
    'metro',
    'bus',
    'ship',
  ];

  it.each(variants)('builds valid glTF 2.0 binary (.glb) for %s', (variant) => {
    const glb = buildVehicleGlb(variant);
    const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength);

    expect(glb.byteLength).toBeGreaterThan(200);
    expect(glb.byteLength % 4).toBe(0);
    // Magic header 'glTF' = 0x46546C67
    expect(view.getUint32(0, true)).toBe(0x46546c67);
    // glTF version 2
    expect(view.getUint32(4, true)).toBe(2);
    // Declared total length matches buffer size
    expect(view.getUint32(8, true)).toBe(glb.byteLength);

    // JSON chunk header ('JSON' = 0x4E4F534A)
    const jsonLength = view.getUint32(12, true);
    expect(view.getUint32(16, true)).toBe(0x4e4f534a);
    const jsonText = new TextDecoder().decode(glb.slice(20, 20 + jsonLength)).trim();
    const parsed = JSON.parse(jsonText);

    expect(parsed.asset.version).toBe('2.0');
    expect(parsed.meshes[0].primitives[0].attributes.POSITION).toBe(0);
    expect(parsed.accessors[0].count).toBeGreaterThan(0);

    // BIN chunk header ('BIN\0' = 0x004E4942)
    const binHeaderOffset = 20 + jsonLength;
    expect(view.getUint32(binHeaderOffset + 4, true)).toBe(0x004e4942);
  });
});

describe('extractVehicleBadgeLabel', () => {
  it('prefers cleaned routeId for urban transit', () => {
    const bus: VehicleRecord = {
      id: 'gtt-123',
      type: 'bus',
      callsign: 'GTT 15',
      lat: 45.07,
      lon: 7.68,
      altitude: 240,
      speed: 8,
      heading: 90,
      updatedAt: Date.now(),
      meta: { routeId: '15' },
    };
    expect(extractVehicleBadgeLabel(bus)).toBe('15');
  });

  it('uses callsign for aircraft and ships', () => {
    const plane: VehicleRecord = {
      id: 'adsb-1',
      type: 'aircraft',
      callsign: 'RYR42AB',
      lat: 45.4,
      lon: 9.1,
      altitude: 10000,
      speed: 230,
      heading: 180,
      updatedAt: Date.now(),
    };
    expect(extractVehicleBadgeLabel(plane)).toBe('RYR42AB');
  });
});

describe('resolveIconVariant', () => {
  const basePlane: VehicleRecord = {
    id: 'a1',
    type: 'aircraft',
    callsign: 'ITA101',
    lat: 41.8,
    lon: 12.2,
    altitude: 8000,
    speed: 220,
    heading: 120,
    updatedAt: Date.now(),
  };

  it('maps FR24 aircraft sizes and helicopters accurately', () => {
    expect(resolveIconVariant({ ...basePlane, meta: { aircraftSize: 'heavy' } })).toBe('aircraft_heavy');
    expect(resolveIconVariant({ ...basePlane, meta: { aircraftSize: 'medium' } })).toBe('aircraft_medium');
    expect(resolveIconVariant({ ...basePlane, meta: { aircraftSize: 'regional' } })).toBe('aircraft_regional');
    expect(resolveIconVariant({ ...basePlane, meta: { aircraftSize: 'light' } })).toBe('aircraft_light');
    expect(resolveIconVariant({ ...basePlane, meta: { isHelicopter: true } })).toBe('helicopter');
    expect(resolveIconVariant(basePlane)).toBe('aircraft_medium');
  });
});
